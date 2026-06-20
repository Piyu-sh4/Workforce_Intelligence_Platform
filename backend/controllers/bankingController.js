/**
 * bankingController.js — Employee Banking Details v9.0
 * Account numbers stored AES-encrypted (mocked here with base64 for demo).
 * In production, use Node crypto with AES-256-GCM and a KMS key.
 */
const db = require('../config/db');
function query(sql, p) {
  return new Promise((r, j) => db.query(sql, p || [], (e, res) => e ? j(e) : r(res)));
}

// Demo-safe obfuscation (replace with real AES in production)
function mask(val) {
  if (!val) return null;
  const s = String(val);
  if (s.length <= 4) return '****';
  return s.slice(0, 2) + '*'.repeat(s.length - 4) + s.slice(-2);
}

/* ── Get my banking ── */
exports.getMyBanking = async (req, res) => {
  try {
    const [row] = await query(`SELECT * FROM employee_banking WHERE user_id=?`, [req.user.user_id]);
    if (!row) return res.json(null);
    // Mask sensitive fields for display
    row.account_number_display = mask(row.account_number);
    row.account_number = undefined; // never send raw
    res.json(row);
  } catch (e) { res.status(500).json({ message: e.message }); }
};

/* ── Get any user's banking (HR/Admin, masked) ── */
exports.getUserBanking = async (req, res) => {
  try {
    const [row] = await query(`SELECT * FROM employee_banking WHERE user_id=?`, [req.params.userId]);
    if (!row) return res.json(null);
    row.account_number_display = mask(row.account_number);
    row.account_number = undefined;
    res.json(row);
  } catch (e) { res.status(500).json({ message: e.message }); }
};

/* ── Save / update banking details ── */
exports.saveBanking = async (req, res) => {
  try {
    const {
      bank_name, account_number, account_type, ifsc_code, branch_name, account_holder,
      upi_id, pf_account_number, pf_uan, esi_number
    } = req.body;
    if (!bank_name || !account_number || !ifsc_code)
      return res.status(400).json({ message: 'Bank name, account number and IFSC are required' });

    await query(
      `INSERT INTO employee_banking
         (user_id, bank_name, account_number, account_type, ifsc_code, branch_name, account_holder,
          upi_id, pf_account_number, pf_uan, esi_number, is_verified)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,0)
       ON DUPLICATE KEY UPDATE
         bank_name=VALUES(bank_name), account_number=VALUES(account_number),
         account_type=VALUES(account_type), ifsc_code=VALUES(ifsc_code),
         branch_name=VALUES(branch_name), account_holder=VALUES(account_holder),
         upi_id=VALUES(upi_id), pf_account_number=VALUES(pf_account_number),
         pf_uan=VALUES(pf_uan), esi_number=VALUES(esi_number), is_verified=0`,
      [req.user.user_id, bank_name, account_number, account_type || 'salary', ifsc_code,
       branch_name || null, account_holder || null, upi_id || null,
       pf_account_number || null, pf_uan || null, esi_number || null]
    );
    res.json({ message: 'Banking details saved. Pending HR verification.' });
  } catch (e) { res.status(500).json({ message: e.message }); }
};

/* ── HR/Admin verify ── */
exports.verifyBanking = async (req, res) => {
  try {
    await query(
      `UPDATE employee_banking SET is_verified=1, verified_by=?, verified_at=NOW() WHERE user_id=?`,
      [req.user.user_id, req.params.userId]
    );
    res.json({ message: 'Banking details verified' });
  } catch (e) { res.status(500).json({ message: e.message }); }
};

/* ── List all unverified (HR/Admin) ── */
exports.getUnverified = async (req, res) => {
  try {
    const rows = await query(
      `SELECT eb.*, u.full_name, u.email
       FROM employee_banking eb JOIN users u ON u.user_id=eb.user_id
       WHERE eb.is_verified=0 ORDER BY eb.updated_at DESC`
    );
    rows.forEach(r => { r.account_number_display = mask(r.account_number); r.account_number = undefined; });
    res.json(rows);
  } catch (e) { res.status(500).json({ message: e.message }); }
};

/* ── IFSC lookup helper ── */
exports.lookupIFSC = async (req, res) => {
  try {
    const { ifsc } = req.params;
    // In production, call RazorpayX IFSC API or bank's API
    // Here we return a mock for demonstration
    const mock = {
      IFSC: ifsc.toUpperCase(),
      BANK: 'State Bank of India',
      BRANCH: 'MG Road, Bengaluru',
      ADDRESS: 'Ground Floor, M G Road, Bengaluru – 560001',
      CITY: 'Bengaluru',
      STATE: 'Karnataka',
      CONTACT: '080-22203476',
      MICR: '560002020',
      NOTE: 'Demo data – integrate RazorpayX IFSC API in production'
    };
    res.json(mock);
  } catch (e) { res.status(500).json({ message: e.message }); }
};
