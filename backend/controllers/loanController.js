/**
 * loanController.js — Employee Loan Portal v8.0
 * Full workflow: Apply → Manager → HR → Admin → Disburse → Repayment Schedule
 */
const db = require('../config/db');

function query(sql, params) {
  return new Promise((resolve, reject) =>
    db.query(sql, params || [], (err, res) => err ? reject(err) : resolve(res))
  );
}

/* ── EMI calculator helper ──────────────────────────────── */
function calculateEMI(principal, annualRate, months) {
  const r = annualRate / 12 / 100;
  if (r === 0) return { emi: principal / months, total: principal, interest: 0 };
  const emi = (principal * r * Math.pow(1 + r, months)) / (Math.pow(1 + r, months) - 1);
  const total = emi * months;
  return {
    emi: Math.round(emi * 100) / 100,
    total: Math.round(total * 100) / 100,
    interest: Math.round((total - principal) * 100) / 100
  };
}

function buildRepaymentSchedule(loanId, userId, principal, annualRate, months, startDate) {
  const r = annualRate / 12 / 100;
  let balance = principal;
  const schedule = [];
  const start = new Date(startDate);
  for (let i = 1; i <= months; i++) {
    const interest = Math.round(balance * r * 100) / 100;
    const { emi } = calculateEMI(principal, annualRate, months);
    const principalPart = Math.round((emi - interest) * 100) / 100;
    const dueDate = new Date(start);
    dueDate.setMonth(dueDate.getMonth() + i - 1);
    schedule.push([loanId, userId, i, dueDate.toISOString().split('T')[0],
                   Math.round(emi * 100) / 100, principalPart, interest]);
    balance -= principalPart;
  }
  return schedule;
}

/* ── Rate lookup ────────────────────────────────────────── */
async function getLoanRate(loan_type) {
  const key = `loan_interest_${loan_type}`;
  const [row] = await query(`SELECT setting_value FROM company_settings WHERE setting_key=?`, [key]);
  return parseFloat(row?.setting_value || 9.0);
}

/* ══════════════════════════════════════════════════════
   EMPLOYEE — Apply & View
══════════════════════════════════════════════════════ */

exports.getMyLoans = async (req, res) => {
  try {
    const loans = await query(
      `SELECT l.*,
              m.full_name AS manager_name,
              d.full_name AS disbursed_by_name
       FROM loan_applications l
       LEFT JOIN users m ON l.manager_id = m.user_id
       LEFT JOIN users d ON l.disbursed_by = d.user_id
       WHERE l.user_id = ?
       ORDER BY l.created_at DESC`,
      [req.user.user_id]
    );
    res.json(loans);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching loans', error: err.message });
  }
};

exports.getMyRepayments = async (req, res) => {
  try {
    const { loan_id } = req.params;
    const repayments = await query(
      `SELECT r.* FROM loan_repayments r
       JOIN loan_applications l ON r.loan_id = l.loan_id
       WHERE r.loan_id=? AND l.user_id=?
       ORDER BY r.installment_no`,
      [loan_id, req.user.user_id]
    );
    res.json(repayments);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching repayments', error: err.message });
  }
};

exports.checkEligibility = async (req, res) => {
  try {
    const uid = req.user.user_id;
    // Get salary and tenure
    const [user] = await query(
      `SELECT base_salary, join_date FROM users WHERE user_id=?`, [uid]
    );
    if (!user) return res.status(404).json({ message: 'User not found' });
    const tenure_months = Math.floor(
      (Date.now() - new Date(user.join_date)) / (1000 * 60 * 60 * 24 * 30)
    );
    const [multRow] = await query(`SELECT setting_value FROM company_settings WHERE setting_key='loan_max_multiplier'`);
    const multiplier = parseFloat(multRow?.setting_value || 6);
    const max_loan = Math.round(user.base_salary * multiplier);

    // Check existing active loans
    const [{ active_count }] = await query(
      `SELECT COUNT(*) AS active_count FROM loan_applications
       WHERE user_id=? AND status NOT IN ('closed','rejected')`, [uid]
    );

    res.json({
      eligible: tenure_months >= 12 && active_count === 0,
      tenure_months,
      monthly_salary: user.base_salary,
      max_loan_amount: max_loan,
      active_loans: active_count,
      reasons: [
        tenure_months < 12 ? '⚠️ Minimum 12 months tenure required' : null,
        active_count > 0 ? '⚠️ Already has an active loan' : null
      ].filter(Boolean)
    });
  } catch (err) {
    res.status(500).json({ message: 'Eligibility check failed', error: err.message });
  }
};

exports.calculateEMIRoute = async (req, res) => {
  try {
    const { principal, loan_type = 'personal', tenure_months } = req.body;
    if (!principal || !tenure_months) return res.status(400).json({ message: 'principal and tenure_months required' });
    const rate = await getLoanRate(loan_type);
    const result = calculateEMI(parseFloat(principal), rate, parseInt(tenure_months));
    res.json({ principal: parseFloat(principal), annual_rate: rate, tenure_months: parseInt(tenure_months), ...result });
  } catch (err) {
    res.status(500).json({ message: 'EMI calculation failed', error: err.message });
  }
};

exports.applyLoan = async (req, res) => {
  try {
    const uid = req.user.user_id;
    const { loan_type, amount_requested, tenure_months, purpose } = req.body;
    if (!loan_type || !amount_requested || !tenure_months)
      return res.status(400).json({ message: 'loan_type, amount_requested, tenure_months required' });

    // Eligibility quick check
    const [{ active_count }] = await query(
      `SELECT COUNT(*) AS active_count FROM loan_applications WHERE user_id=? AND status NOT IN ('closed','rejected')`, [uid]
    );
    if (active_count > 0) return res.status(400).json({ message: 'You already have an active loan application' });

    const rate = await getLoanRate(loan_type);
    const { emi, total, interest } = calculateEMI(parseFloat(amount_requested), rate, parseInt(tenure_months));

    // Find reporting manager
    const [user] = await query(`SELECT department_id FROM users WHERE user_id=?`, [uid]);
    const managers = await query(
      `SELECT user_id FROM users WHERE role_id=3 AND department_id=? AND status='active' LIMIT 1`,
      [user?.department_id || 0]
    );
    const manager_id = managers[0]?.user_id || null;

    const result = await query(
      `INSERT INTO loan_applications
         (user_id, loan_type, amount_requested, tenure_months, interest_rate, purpose,
          emi_amount, total_payable, manager_id, status)
       VALUES (?,?,?,?,?,?,?,?,?,'pending')`,
      [uid, loan_type, amount_requested, tenure_months, rate, purpose, emi, total, manager_id]
    );

    // Notify manager if exists
    if (manager_id) {
      const [emp] = await query(`SELECT full_name FROM users WHERE user_id=?`, [uid]);
      await query(
        `INSERT INTO alerts (user_id, type, message) VALUES (?,?,?)`,
        [manager_id, 'loan', `📋 ${emp.full_name} has applied for a ₹${amount_requested} ${loan_type} loan. Please review.`]
      ).catch(() => {});
    }

    res.status(201).json({ message: 'Loan application submitted', loan_id: result.insertId, emi, total_payable: total, interest });
  } catch (err) {
    res.status(500).json({ message: 'Error applying for loan', error: err.message });
  }
};

/* ══════════════════════════════════════════════════════
   MANAGER / HR / ADMIN — Review & Approve
══════════════════════════════════════════════════════ */

exports.getAllLoans = async (req, res) => {
  try {
    const { status } = req.query;
    let sql = `
      SELECT l.*, u.full_name, u.email, u.designation, u.base_salary,
             m.full_name AS manager_name
      FROM loan_applications l
      JOIN users u ON l.user_id = u.user_id
      LEFT JOIN users m ON l.manager_id = m.user_id
    `;
    const params = [];
    if (status) { sql += ` WHERE l.status=?`; params.push(status); }
    sql += ` ORDER BY l.created_at DESC`;
    const loans = await query(sql, params);
    res.json(loans);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching loans', error: err.message });
  }
};

exports.managerReview = async (req, res) => {
  try {
    const { action, note } = req.body;
    if (!['approved', 'rejected'].includes(action))
      return res.status(400).json({ message: 'action must be approved or rejected' });
    const [loan] = await query(`SELECT * FROM loan_applications WHERE loan_id=?`, [req.params.id]);
    if (!loan) return res.status(404).json({ message: 'Loan not found' });
    const newStatus = action === 'approved' ? 'manager_approved' : 'rejected';
    await query(
      `UPDATE loan_applications SET manager_action=?, manager_note=?, manager_at=NOW(), status=? WHERE loan_id=?`,
      [action, note, newStatus, req.params.id]
    );
    // Notify next approver (HR) if approved
    if (action === 'approved') {
      const hrs = await query(`SELECT user_id FROM users WHERE role_id=4 AND status='active' LIMIT 3`);
      for (const hr of hrs) {
        await query(`INSERT INTO alerts (user_id, type, message) VALUES (?,?,?)`,
          [hr.user_id, 'loan', `📋 Loan #${req.params.id} approved by Manager — awaiting HR review`]).catch(() => {});
      }
    }
    res.json({ message: `Loan ${action} by Manager` });
  } catch (err) {
    res.status(500).json({ message: 'Error reviewing loan', error: err.message });
  }
};

exports.hrReview = async (req, res) => {
  try {
    const { action, note } = req.body;
    const newStatus = action === 'approved' ? 'hr_approved' : 'rejected';
    await query(
      `UPDATE loan_applications SET hr_action=?, hr_note=?, hr_at=NOW(), status=? WHERE loan_id=?`,
      [action, note, newStatus, req.params.id]
    );
    if (action === 'approved') {
      const admins = await query(`SELECT user_id FROM users WHERE role_id=1 AND status='active' LIMIT 2`);
      for (const a of admins) {
        await query(`INSERT INTO alerts (user_id, type, message) VALUES (?,?,?)`,
          [a.user_id, 'loan', `📋 Loan #${req.params.id} approved by HR — awaiting Admin approval`]).catch(() => {});
      }
    }
    res.json({ message: `Loan ${action} by HR` });
  } catch (err) {
    res.status(500).json({ message: 'Error in HR review', error: err.message });
  }
};

exports.adminApprove = async (req, res) => {
  try {
    const { action, note } = req.body;
    const newStatus = action === 'approved' ? 'admin_approved' : 'rejected';
    await query(
      `UPDATE loan_applications SET admin_action=?, admin_note=?, admin_at=NOW(), status=? WHERE loan_id=?`,
      [action, note, newStatus, req.params.id]
    );
    res.json({ message: `Loan ${action} by Admin` });
  } catch (err) {
    res.status(500).json({ message: 'Error in admin approval', error: err.message });
  }
};

exports.disburseLoan = async (req, res) => {
  try {
    const { amount_disbursed, repayment_start } = req.body;
    const [loan] = await query(`SELECT * FROM loan_applications WHERE loan_id=?`, [req.params.id]);
    if (!loan) return res.status(404).json({ message: 'Loan not found' });
    if (loan.status !== 'admin_approved') return res.status(400).json({ message: 'Loan must be admin_approved before disbursement' });

    await query(
      `UPDATE loan_applications
       SET status='disbursed', disbursed_at=NOW(), disbursed_by=?, amount_disbursed=?, repayment_start=?
       WHERE loan_id=?`,
      [req.user.user_id, amount_disbursed || loan.amount_requested, repayment_start, req.params.id]
    );

    // Build repayment schedule
    const schedule = buildRepaymentSchedule(
      loan.loan_id, loan.user_id,
      parseFloat(amount_disbursed || loan.amount_requested),
      parseFloat(loan.interest_rate),
      parseInt(loan.tenure_months),
      repayment_start || new Date().toISOString().split('T')[0]
    );
    for (const row of schedule) {
      await query(
        `INSERT IGNORE INTO loan_repayments (loan_id, user_id, installment_no, due_date, amount_due, principal_part, interest_part)
         VALUES (?,?,?,?,?,?,?)`, row
      );
    }

    // Notify employee
    await query(`INSERT INTO alerts (user_id, type, message) VALUES (?,?,?)`,
      [loan.user_id, 'loan', `✅ Your ${loan.loan_type} loan of ₹${amount_disbursed || loan.amount_requested} has been disbursed!`]
    ).catch(() => {});

    res.json({ message: 'Loan disbursed and repayment schedule created', installments: schedule.length });
  } catch (err) {
    res.status(500).json({ message: 'Error disbursing loan', error: err.message });
  }
};

exports.getLoanRepayments = async (req, res) => {
  try {
    const repayments = await query(
      `SELECT r.*, u.full_name
       FROM loan_repayments r
       JOIN users u ON r.user_id = u.user_id
       WHERE r.loan_id=?
       ORDER BY r.installment_no`,
      [req.params.id]
    );
    res.json(repayments);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching repayments', error: err.message });
  }
};

exports.markRepaymentPaid = async (req, res) => {
  try {
    const { paid_date, amount_paid } = req.body;
    await query(
      `UPDATE loan_repayments SET status='paid', paid_date=?, amount_paid=? WHERE repayment_id=?`,
      [paid_date || new Date().toISOString().split('T')[0], amount_paid, req.params.repayment_id]
    );
    res.json({ message: 'Repayment marked as paid' });
  } catch (err) {
    res.status(500).json({ message: 'Error marking repayment', error: err.message });
  }
};
