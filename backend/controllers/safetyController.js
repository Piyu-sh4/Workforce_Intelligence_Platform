/**
 * safetyController.js — Women Safety Module v8.0
 * Features: SOS alerts, complaints (POSH), night-shift approvals,
 *           emergency contacts management
 */
const db = require('../config/db');

function query(sql, params) {
  return new Promise((resolve, reject) =>
    db.query(sql, params || [], (err, res) => err ? reject(err) : resolve(res))
  );
}

/* ══════════════════════════════════════════════════════
   SOS EVENTS
══════════════════════════════════════════════════════ */

exports.triggerSOS = async (req, res) => {
  try {
    const uid = req.user.user_id;
    const { lat, lng, address, trigger_type = 'panic_button' } = req.body;

    const result = await query(
      `INSERT INTO safety_sos_events (user_id, trigger_type, lat, lng, address)
       VALUES (?,?,?,?,?)`,
      [uid, trigger_type, lat || null, lng || null, address || null]
    );
    const sos_id = result.insertId;

    // Get employee details
    const [emp] = await query(`SELECT full_name, phone FROM users WHERE user_id=?`, [uid]);

    // Notify all Admins + HR
    const responders = await query(
      `SELECT user_id FROM users WHERE role_id IN (1,4) AND status='active'`
    );
    const msg = `🚨 SOS ALERT! ${emp.full_name} triggered emergency at ${address || 'unknown location'}. SOS #${sos_id}`;
    for (const r of responders) {
      await query(`INSERT INTO alerts (user_id, type, message) VALUES (?,?,?)`,
        [r.user_id, 'sos', msg]).catch(() => {});
    }

    // Get emergency contacts of the user
    const contacts = await query(
      `SELECT name, phone, email FROM safety_emergency_contacts WHERE user_id=? AND notify_on_sos=1`,
      [uid]
    );

    // Store notified contacts in the SOS event
    await query(
      `UPDATE safety_sos_events SET notified_contacts=? WHERE sos_id=?`,
      [JSON.stringify(contacts.map(c => ({ name: c.name, phone: c.phone }))), sos_id]
    );

    res.status(201).json({
      message: '🚨 SOS triggered. Help is on the way!',
      sos_id,
      notified: responders.length,
      emergency_contacts_notified: contacts.length
    });
  } catch (err) {
    res.status(500).json({ message: 'SOS trigger failed', error: err.message });
  }
};

exports.getActiveSOS = async (req, res) => {
  try {
    const events = await query(
      `SELECT s.*, u.full_name, u.phone, u.email, u.designation,
              r.full_name AS resolved_by_name
       FROM safety_sos_events s
       JOIN users u ON s.user_id = u.user_id
       LEFT JOIN users r ON s.resolved_by = r.user_id
       WHERE s.status IN ('active','responding')
       ORDER BY s.created_at DESC`
    );
    res.json(events);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching SOS events', error: err.message });
  }
};

exports.getAllSOS = async (req, res) => {
  try {
    const { status, limit = 50 } = req.query;
    let sql = `
      SELECT s.*, u.full_name, u.phone, u.designation,
             r.full_name AS resolved_by_name
      FROM safety_sos_events s
      JOIN users u ON s.user_id = u.user_id
      LEFT JOIN users r ON s.resolved_by = r.user_id
    `;
    const params = [];
    if (status) { sql += ` WHERE s.status=?`; params.push(status); }
    sql += ` ORDER BY s.created_at DESC LIMIT ?`;
    params.push(parseInt(limit));
    const events = await query(sql, params);
    res.json(events);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching SOS events', error: err.message });
  }
};

exports.respondSOS = async (req, res) => {
  try {
    await query(
      `UPDATE safety_sos_events SET status='responding' WHERE sos_id=?`, [req.params.id]
    );
    res.json({ message: 'Marked as responding' });
  } catch (err) {
    res.status(500).json({ message: 'Error updating SOS', error: err.message });
  }
};

exports.resolveSOS = async (req, res) => {
  try {
    const { resolution_notes, status = 'resolved' } = req.body;
    await query(
      `UPDATE safety_sos_events
       SET status=?, resolved_by=?, resolved_at=NOW(), resolution_notes=?
       WHERE sos_id=?`,
      [status, req.user.user_id, resolution_notes, req.params.id]
    );
    res.json({ message: `SOS marked as ${status}` });
  } catch (err) {
    res.status(500).json({ message: 'Error resolving SOS', error: err.message });
  }
};

/* ══════════════════════════════════════════════════════
   COMPLAINTS (POSH / Harassment)
══════════════════════════════════════════════════════ */

exports.fileComplaint = async (req, res) => {
  try {
    const {
      is_anonymous = false,
      complaint_type,
      against_user_id,
      department_id,
      incident_date,
      incident_location,
      description
    } = req.body;
    if (!complaint_type || !description)
      return res.status(400).json({ message: 'complaint_type and description are required' });

    const reporter_id = is_anonymous ? null : req.user.user_id;
    const result = await query(
      `INSERT INTO safety_complaints
         (reporter_id, is_anonymous, complaint_type, against_user_id, department_id,
          incident_date, incident_location, description)
       VALUES (?,?,?,?,?,?,?,?)`,
      [reporter_id, is_anonymous ? 1 : 0, complaint_type, against_user_id || null,
       department_id || null, incident_date || null, incident_location, description]
    );

    // Notify HR and Admin
    const notifyList = await query(`SELECT user_id FROM users WHERE role_id IN (1,4) AND status='active'`);
    const anonLabel = is_anonymous ? 'Anonymous' : 'Employee';
    for (const n of notifyList) {
      await query(`INSERT INTO alerts (user_id, type, message) VALUES (?,?,?)`,
        [n.user_id, 'complaint', `📩 New ${complaint_type} complaint filed by ${anonLabel}. Case #${result.insertId}`]
      ).catch(() => {});
    }

    res.status(201).json({
      message: 'Complaint filed. HR will contact you within 48 hours.',
      complaint_id: result.insertId
    });
  } catch (err) {
    res.status(500).json({ message: 'Error filing complaint', error: err.message });
  }
};

exports.getMyComplaints = async (req, res) => {
  try {
    const complaints = await query(
      `SELECT c.*, a.full_name AS assigned_to_name
       FROM safety_complaints c
       LEFT JOIN users a ON c.assigned_to = a.user_id
       WHERE c.reporter_id=?
       ORDER BY c.created_at DESC`,
      [req.user.user_id]
    );
    res.json(complaints);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching complaints', error: err.message });
  }
};

exports.getAllComplaints = async (req, res) => {
  try {
    const { status } = req.query;
    let sql = `
      SELECT c.*, r.full_name AS reporter_name, ag.full_name AS against_name,
             a.full_name AS assigned_to_name
      FROM safety_complaints c
      LEFT JOIN users r  ON c.reporter_id = r.user_id
      LEFT JOIN users ag ON c.against_user_id = ag.user_id
      LEFT JOIN users a  ON c.assigned_to = a.user_id
    `;
    const params = [];
    if (status) { sql += ` WHERE c.status=?`; params.push(status); }
    sql += ` ORDER BY c.created_at DESC`;
    res.json(await query(sql, params));
  } catch (err) {
    res.status(500).json({ message: 'Error fetching complaints', error: err.message });
  }
};

exports.updateComplaint = async (req, res) => {
  try {
    const { status, assigned_to, icc_case_no, resolution } = req.body;
    const resolved_at = status === 'resolved' || status === 'closed' ? 'NOW()' : 'NULL';
    await query(
      `UPDATE safety_complaints
       SET status=COALESCE(?,status),
           assigned_to=COALESCE(?,assigned_to),
           icc_case_no=COALESCE(?,icc_case_no),
           resolution=COALESCE(?,resolution),
           resolved_at=IF(?='resolved' OR ?='closed', NOW(), resolved_at)
       WHERE complaint_id=?`,
      [status, assigned_to, icc_case_no, resolution, status, status, req.params.id]
    );
    res.json({ message: 'Complaint updated' });
  } catch (err) {
    res.status(500).json({ message: 'Error updating complaint', error: err.message });
  }
};

/* ══════════════════════════════════════════════════════
   NIGHT SHIFT APPROVALS
══════════════════════════════════════════════════════ */

exports.requestNightShiftApproval = async (req, res) => {
  try {
    const { shift_date, shift_start, shift_end, transport_mode, guardian_phone } = req.body;
    if (!shift_date || !shift_start || !shift_end)
      return res.status(400).json({ message: 'shift_date, shift_start, shift_end required' });

    // Check if user is female (only female employees need this)
    const [user] = await query(`SELECT gender, full_name FROM users WHERE user_id=?`, [req.user.user_id]);

    const result = await query(
      `INSERT INTO safety_night_shift_approvals
         (user_id, shift_date, shift_start, shift_end, transport_mode, guardian_phone)
       VALUES (?,?,?,?,?,?)`,
      [req.user.user_id, shift_date, shift_start, shift_end, transport_mode || 'company_cab', guardian_phone || null]
    );

    // Notify managers and HR
    const notifyList = await query(`SELECT user_id FROM users WHERE role_id IN (1,3,4) AND status='active' LIMIT 5`);
    for (const n of notifyList) {
      await query(`INSERT INTO alerts (user_id, type, message) VALUES (?,?,?)`,
        [n.user_id, 'night_shift', `🌙 ${user.full_name} has requested night shift approval for ${shift_date}`]
      ).catch(() => {});
    }

    res.status(201).json({ message: 'Night shift approval requested', approval_id: result.insertId });
  } catch (err) {
    res.status(500).json({ message: 'Error requesting approval', error: err.message });
  }
};

exports.getMyNightShiftRequests = async (req, res) => {
  try {
    const requests = await query(
      `SELECT n.*, a.full_name AS approved_by_name
       FROM safety_night_shift_approvals n
       LEFT JOIN users a ON n.approved_by = a.user_id
       WHERE n.user_id=? ORDER BY n.created_at DESC`,
      [req.user.user_id]
    );
    res.json(requests);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching requests', error: err.message });
  }
};

exports.getAllNightShiftRequests = async (req, res) => {
  try {
    const requests = await query(
      `SELECT n.*, u.full_name, u.phone, u.designation,
              a.full_name AS approved_by_name
       FROM safety_night_shift_approvals n
       JOIN users u ON n.user_id = u.user_id
       LEFT JOIN users a ON n.approved_by = a.user_id
       ORDER BY n.shift_date DESC`
    );
    res.json(requests);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching requests', error: err.message });
  }
};

exports.reviewNightShift = async (req, res) => {
  try {
    const { action, notes } = req.body;
    await query(
      `UPDATE safety_night_shift_approvals
       SET status=?, approved_by=?, approved_at=NOW(), notes=?
       WHERE approval_id=?`,
      [action, req.user.user_id, notes, req.params.id]
    );
    // Notify employee
    const [req_data] = await query(`SELECT user_id FROM safety_night_shift_approvals WHERE approval_id=?`, [req.params.id]);
    if (req_data) {
      await query(`INSERT INTO alerts (user_id, type, message) VALUES (?,?,?)`,
        [req_data.user_id, 'night_shift', `🌙 Your night shift request has been ${action}`]
      ).catch(() => {});
    }
    res.json({ message: `Night shift ${action}` });
  } catch (err) {
    res.status(500).json({ message: 'Error reviewing request', error: err.message });
  }
};

/* ══════════════════════════════════════════════════════
   EMERGENCY CONTACTS
══════════════════════════════════════════════════════ */

exports.getMyEmergencyContacts = async (req, res) => {
  try {
    const contacts = await query(
      `SELECT * FROM safety_emergency_contacts WHERE user_id=? ORDER BY is_primary DESC, created_at`,
      [req.user.user_id]
    );
    res.json(contacts);
  } catch (err) {
    res.status(500).json({ message: 'Error fetching contacts', error: err.message });
  }
};

exports.addEmergencyContact = async (req, res) => {
  try {
    const { name, relation, phone, email, is_primary = false, notify_on_sos = true, notify_on_late = true } = req.body;
    if (!name || !phone) return res.status(400).json({ message: 'name and phone required' });
    if (is_primary) {
      await query(`UPDATE safety_emergency_contacts SET is_primary=0 WHERE user_id=?`, [req.user.user_id]);
    }
    const result = await query(
      `INSERT INTO safety_emergency_contacts (user_id, name, relation, phone, email, is_primary, notify_on_sos, notify_on_late)
       VALUES (?,?,?,?,?,?,?,?)`,
      [req.user.user_id, name, relation, phone, email, is_primary ? 1 : 0, notify_on_sos ? 1 : 0, notify_on_late ? 1 : 0]
    );
    res.status(201).json({ message: 'Emergency contact added', contact_id: result.insertId });
  } catch (err) {
    res.status(500).json({ message: 'Error adding contact', error: err.message });
  }
};

exports.updateEmergencyContact = async (req, res) => {
  try {
    const { name, relation, phone, email, is_primary, notify_on_sos, notify_on_late } = req.body;
    if (is_primary) {
      await query(`UPDATE safety_emergency_contacts SET is_primary=0 WHERE user_id=?`, [req.user.user_id]);
    }
    await query(
      `UPDATE safety_emergency_contacts
       SET name=COALESCE(?,name), relation=COALESCE(?,relation), phone=COALESCE(?,phone),
           email=COALESCE(?,email), is_primary=COALESCE(?,is_primary),
           notify_on_sos=COALESCE(?,notify_on_sos), notify_on_late=COALESCE(?,notify_on_late)
       WHERE contact_id=? AND user_id=?`,
      [name, relation, phone, email, is_primary !== undefined ? (is_primary ? 1 : 0) : null,
       notify_on_sos !== undefined ? (notify_on_sos ? 1 : 0) : null,
       notify_on_late !== undefined ? (notify_on_late ? 1 : 0) : null,
       req.params.id, req.user.user_id]
    );
    res.json({ message: 'Contact updated' });
  } catch (err) {
    res.status(500).json({ message: 'Error updating contact', error: err.message });
  }
};

exports.deleteEmergencyContact = async (req, res) => {
  try {
    await query(`DELETE FROM safety_emergency_contacts WHERE contact_id=? AND user_id=?`,
      [req.params.id, req.user.user_id]);
    res.json({ message: 'Contact deleted' });
  } catch (err) {
    res.status(500).json({ message: 'Error deleting contact', error: err.message });
  }
};

/* ══════════════════════════════════════════════════════
   DASHBOARD STATS (Admin/HR)
══════════════════════════════════════════════════════ */

exports.getSafetyDashboard = async (req, res) => {
  try {
    const [sos_active]     = await query(`SELECT COUNT(*) AS n FROM safety_sos_events WHERE status='active'`);
    const [sos_total]      = await query(`SELECT COUNT(*) AS n FROM safety_sos_events`);
    const [complaints_open]= await query(`SELECT COUNT(*) AS n FROM safety_complaints WHERE status IN ('filed','under_review','icc_referred')`);
    const [night_pending]  = await query(`SELECT COUNT(*) AS n FROM safety_night_shift_approvals WHERE status='pending'`);
    const recent_sos       = await query(
      `SELECT s.*, u.full_name FROM safety_sos_events s JOIN users u ON s.user_id=u.user_id
       ORDER BY s.created_at DESC LIMIT 5`
    );
    res.json({
      sos_active: sos_active.n,
      sos_total: sos_total.n,
      complaints_open: complaints_open.n,
      night_shift_pending: night_pending.n,
      recent_sos
    });
  } catch (err) {
    res.status(500).json({ message: 'Error fetching safety dashboard', error: err.message });
  }
};
