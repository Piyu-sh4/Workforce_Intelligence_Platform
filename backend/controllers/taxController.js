/**
 * taxController.js — Income Tax Portal v8.0
 * Features: Tax calculator (old/new regime), HRA, 80C deductions,
 *           declaration submission, Form 16 listing, TDS summary
 */
const db = require('../config/db');

function query(sql, params) {
  return new Promise((resolve, reject) =>
    db.query(sql, params || [], (err, res) => err ? reject(err) : resolve(res))
  );
}

/* ── helpers ────────────────────────────────────────────── */

function calcTaxNewRegime(taxable) {
  // FY 2024-25 New Regime slabs
  if (taxable <= 300000) return 0;
  if (taxable <= 600000) return (taxable - 300000) * 0.05;
  if (taxable <= 900000) return 15000 + (taxable - 600000) * 0.10;
  if (taxable <= 1200000) return 45000 + (taxable - 900000) * 0.15;
  if (taxable <= 1500000) return 90000 + (taxable - 1200000) * 0.20;
  return 150000 + (taxable - 1500000) * 0.30;
}

function calcTaxOldRegime(taxable) {
  // FY 2024-25 Old Regime slabs
  if (taxable <= 250000) return 0;
  if (taxable <= 500000) return (taxable - 250000) * 0.05;
  if (taxable <= 1000000) return 12500 + (taxable - 500000) * 0.20;
  return 112500 + (taxable - 1000000) * 0.30;
}

function calcHRA(basic, da, rent_paid, is_metro) {
  const actual_hra = basic * 0.40; // assume HRA = 40% basic (city diff handled by metro flag)
  const metro_limit = is_metro ? basic * 0.50 : basic * 0.40;
  const rent_excess = Math.max(0, rent_paid - basic * 0.10);
  return Math.min(actual_hra, metro_limit, rent_excess);
}

function addSurcharge(tax, taxable) {
  let surcharge = 0;
  if (taxable > 5000000 && taxable <= 10000000) surcharge = tax * 0.10;
  else if (taxable > 10000000 && taxable <= 20000000) surcharge = tax * 0.15;
  else if (taxable > 20000000) surcharge = tax * 0.25;
  const cess = (tax + surcharge) * 0.04;
  return tax + surcharge + cess;
}

/* ══════════════════════════════════════════════════════
   TAX CALCULATOR (no auth required for quick calc)
══════════════════════════════════════════════════════ */

exports.calculateTax = async (req, res) => {
  try {
    const {
      gross_income = 0,
      regime = 'new',
      rent_paid = 0,
      is_metro = false,
      ded_80c = 0,     // Max 150000
      ded_80d = 0,     // Max 25000 (50000 senior)
      ded_80e = 0,
      ded_80g = 0,
      ded_nps = 0,     // Max 50000
      ded_other = 0,
    } = req.body;

    const income = parseFloat(gross_income);
    const basic  = income * 0.40; // Estimate basic = 40% of CTC
    const std_deduction = 50000;
    const prof_tax = 2400;

    let taxable = income;
    let deductions_detail = {};

    if (regime === 'old') {
      // Standard deduction
      taxable -= std_deduction;
      // HRA exemption
      const hra_exempt = calcHRA(basic, 0, parseFloat(rent_paid), is_metro);
      taxable -= hra_exempt;
      // Chapter VI-A deductions
      const d80c  = Math.min(parseFloat(ded_80c),  150000);
      const d80d  = Math.min(parseFloat(ded_80d),  25000);
      const d80e  = parseFloat(ded_80e);
      const d80g  = parseFloat(ded_80g);
      const dnps  = Math.min(parseFloat(ded_nps),  50000);
      const dother = parseFloat(ded_other);
      const total_ded = d80c + d80d + d80e + d80g + dnps + dother;
      taxable -= total_ded + prof_tax;
      deductions_detail = { std_deduction, hra_exempt, d80c, d80d, d80e, d80g, dnps, dother, total_deductions: total_ded };
    } else {
      // New regime — only standard deduction of ₹75,000 (Budget 2024)
      taxable -= 75000;
      deductions_detail = { std_deduction: 75000 };
    }

    taxable = Math.max(0, Math.round(taxable));
    const base_tax = regime === 'new' ? calcTaxNewRegime(taxable) : calcTaxOldRegime(taxable);
    const total_tax = Math.round(addSurcharge(base_tax, taxable));
    const monthly_tds = Math.round(total_tax / 12);

    // Rebate u/s 87A
    const rebate = (regime === 'new' && taxable <= 700000) || (regime === 'old' && taxable <= 500000)
      ? Math.min(total_tax, 25000) : 0;
    const tax_payable = Math.max(0, total_tax - rebate);

    res.json({
      gross_income: income,
      regime,
      taxable_income: taxable,
      deductions: deductions_detail,
      base_tax: Math.round(base_tax),
      rebate_87a: rebate,
      tax_payable,
      monthly_tds: Math.round(tax_payable / 12),
      effective_rate: income > 0 ? ((tax_payable / income) * 100).toFixed(2) + '%' : '0%',
      slabs: regime === 'new'
        ? [
            { range: '0 – 3,00,000', rate: '0%' },
            { range: '3,00,001 – 6,00,000', rate: '5%' },
            { range: '6,00,001 – 9,00,000', rate: '10%' },
            { range: '9,00,001 – 12,00,000', rate: '15%' },
            { range: '12,00,001 – 15,00,000', rate: '20%' },
            { range: 'Above 15,00,000', rate: '30%' }
          ]
        : [
            { range: '0 – 2,50,000', rate: '0%' },
            { range: '2,50,001 – 5,00,000', rate: '5%' },
            { range: '5,00,001 – 10,00,000', rate: '20%' },
            { range: 'Above 10,00,000', rate: '30%' }
          ]
    });
  } catch (err) {
    res.status(500).json({ message: 'Tax calculation error', error: err.message });
  }
};

/* ══════════════════════════════════════════════════════
   TAX DECLARATIONS
══════════════════════════════════════════════════════ */

exports.getMyDeclaration = async (req, res) => {
  try {
    const fy = req.query.fy || getCurrentFY();
    const [decl] = await query(
      `SELECT d.*, u.full_name AS approved_by_name
       FROM tax_declarations d
       LEFT JOIN users u ON d.approved_by = u.user_id
       WHERE d.user_id=? AND d.financial_year=?`,
      [req.user.user_id, fy]
    );
    res.json(decl || null);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching declaration', error: err.message });
  }
};

exports.getAllDeclarations = async (req, res) => {
  try {
    const fy = req.query.fy || getCurrentFY();
    const rows = await query(
      `SELECT d.*, u.full_name, u.email, u.designation
       FROM tax_declarations d
       JOIN users u ON d.user_id = u.user_id
       WHERE d.financial_year=?
       ORDER BY d.status, u.full_name`,
      [fy]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching declarations', error: err.message });
  }
};

exports.saveDraft = async (req, res) => {
  try {
    const fy = req.body.financial_year || getCurrentFY();
    const uid = req.user.user_id;
    const {
      regime = 'new', hra_claimed = 0, rent_paid = 0, is_metro = 0,
      ded_80c = 0, ded_80d = 0, ded_80e = 0, ded_80g = 0, ded_nps = 0, ded_hra = 0, ded_other = 0,
      gross_income = 0, taxable_income = 0, tax_liability = 0
    } = req.body;

    await query(
      `INSERT INTO tax_declarations
         (user_id, financial_year, regime, hra_claimed, rent_paid, is_metro,
          ded_80c, ded_80d, ded_80e, ded_80g, ded_nps, ded_hra, ded_other,
          gross_income, taxable_income, tax_liability, status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft')
       ON DUPLICATE KEY UPDATE
         regime=VALUES(regime), hra_claimed=VALUES(hra_claimed), rent_paid=VALUES(rent_paid),
         is_metro=VALUES(is_metro), ded_80c=VALUES(ded_80c), ded_80d=VALUES(ded_80d),
         ded_80e=VALUES(ded_80e), ded_80g=VALUES(ded_80g), ded_nps=VALUES(ded_nps),
         ded_hra=VALUES(ded_hra), ded_other=VALUES(ded_other),
         gross_income=VALUES(gross_income), taxable_income=VALUES(taxable_income),
         tax_liability=VALUES(tax_liability)`,
      [uid, fy, regime, hra_claimed, rent_paid, is_metro,
       ded_80c, ded_80d, ded_80e, ded_80g, ded_nps, ded_hra, ded_other,
       gross_income, taxable_income, tax_liability]
    );
    res.json({ message: 'Draft saved' });
  } catch (err) {
    res.status(500).json({ message: 'Error saving draft', error: err.message });
  }
};

exports.submitDeclaration = async (req, res) => {
  try {
    const fy = req.body.financial_year || getCurrentFY();
    const uid = req.user.user_id;
    // First save the draft content
    await exports.saveDraft({ ...req, body: { ...req.body, financial_year: fy } }, { json: () => {} });
    await query(
      `UPDATE tax_declarations SET status='submitted', submitted_at=NOW()
       WHERE user_id=? AND financial_year=?`,
      [uid, fy]
    );
    res.json({ message: 'Declaration submitted for review' });
  } catch (err) {
    res.status(500).json({ message: 'Error submitting declaration', error: err.message });
  }
};

exports.reviewDeclaration = async (req, res) => {
  try {
    const { user_id, financial_year, action, notes } = req.body;
    if (!['approved', 'rejected'].includes(action))
      return res.status(400).json({ message: 'action must be approved or rejected' });
    await query(
      `UPDATE tax_declarations
       SET status=?, approved_by=?, approved_at=NOW(), notes=?
       WHERE user_id=? AND financial_year=?`,
      [action, req.user.user_id, notes, user_id, financial_year]
    );
    res.json({ message: `Declaration ${action}` });
  } catch (err) {
    res.status(500).json({ message: 'Error reviewing declaration', error: err.message });
  }
};

/* ══════════════════════════════════════════════════════
   FORM 16 & TDS
══════════════════════════════════════════════════════ */

exports.getMyForm16 = async (req, res) => {
  try {
    const records = await query(
      `SELECT * FROM form16_records WHERE user_id=? ORDER BY financial_year DESC`,
      [req.user.user_id]
    );
    res.json(records);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching Form 16', error: err.message });
  }
};

exports.getAllForm16 = async (req, res) => {
  try {
    const fy = req.query.fy || getCurrentFY();
    const rows = await query(
      `SELECT f.*, u.full_name, u.email, u.designation
       FROM form16_records f
       JOIN users u ON f.user_id = u.user_id
       WHERE f.financial_year=?
       ORDER BY u.full_name`,
      [fy]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching Form 16 records', error: err.message });
  }
};

exports.generateForm16 = async (req, res) => {
  try {
    const { user_id, financial_year, gross_salary, total_tds } = req.body;
    if (!user_id || !financial_year) return res.status(400).json({ message: 'user_id and financial_year required' });
    const [setting] = await query(`SELECT setting_value FROM company_settings WHERE setting_key='company_name'`);
    const employer_name = setting?.setting_value || 'Workforce Intelligence Pvt. Ltd.';
    await query(
      `INSERT INTO form16_records (user_id, financial_year, employer_name, employer_tan, gross_salary, total_tds, net_salary)
       VALUES (?,?,?,'BLRW12345D',?,?,?)
       ON DUPLICATE KEY UPDATE gross_salary=VALUES(gross_salary), total_tds=VALUES(total_tds), net_salary=VALUES(net_salary)`,
      [user_id, financial_year, employer_name, gross_salary, total_tds, gross_salary - total_tds]
    );
    res.json({ message: 'Form 16 generated', financial_year });
  } catch (err) {
    res.status(500).json({ message: 'Error generating Form 16', error: err.message });
  }
};

exports.getTdsSummary = async (req, res) => {
  try {
    const fy = req.query.fy || getCurrentFY();
    const uid = req.user.user_id;
    // Pull from salary records where available
    const [decl] = await query(
      `SELECT tds_deducted, tax_liability FROM tax_declarations WHERE user_id=? AND financial_year=?`,
      [uid, fy]
    );
    const salary_rows = await query(
      `SELECT month_year, net_salary, basic_salary FROM salary_records
       WHERE user_id=? AND status='paid' ORDER BY month_year DESC LIMIT 12`,
      [uid]
    );
    res.json({ financial_year: fy, declaration: decl || null, salary_history: salary_rows });
  } catch (err) {
    res.status(500).json({ message: 'Error fetching TDS summary', error: err.message });
  }
};

function getCurrentFY() {
  const now = new Date();
  const yr = now.getFullYear();
  return now.getMonth() >= 3 ? `${yr}-${String(yr + 1).slice(2)}` : `${yr - 1}-${String(yr).slice(2)}`;
}
