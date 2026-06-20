const db = require('../config/db');
const q = (sql,p)=>new Promise((r,j)=>db.query(sql,p||[],(e,res)=>e?j(e):r(res)));

exports.getMyTickets = async (req,res)=>{
  try {
    const rows=await q(`SELECT t.*,u.full_name AS assignee_name FROM helpdesk_tickets t
      LEFT JOIN users u ON u.user_id=t.assigned_to WHERE t.user_id=? ORDER BY t.created_at DESC`,[req.user.user_id]);
    res.json(rows);
  } catch(e){res.status(500).json({message:e.message});}
};

exports.getAllTickets = async (req,res)=>{
  try {
    const {status,category}=req.query;
    let sql=`SELECT t.*,u.full_name,u.email,u2.full_name AS assignee_name FROM helpdesk_tickets t
      JOIN users u ON u.user_id=t.user_id LEFT JOIN users u2 ON u2.user_id=t.assigned_to WHERE 1=1`;
    const p=[];
    if(status){sql+=' AND t.status=?';p.push(status);}
    if(category){sql+=' AND t.category=?';p.push(category);}
    sql+=' ORDER BY FIELD(t.priority,"critical","high","medium","low"), t.created_at ASC';
    res.json(await q(sql,p));
  } catch(e){res.status(500).json({message:e.message});}
};

exports.create = async (req,res)=>{
  try {
    const {category,priority,subject,description}=req.body;
    if(!category||!subject||!description) return res.status(400).json({message:'Category, subject and description required'});
    const r=await q('INSERT INTO helpdesk_tickets (user_id,category,priority,subject,description) VALUES (?,?,?,?,?)',
      [req.user.user_id,category,priority||'medium',subject,description]);
    res.json({message:'Ticket raised',ticket_id:r.insertId});
  } catch(e){res.status(500).json({message:e.message});}
};

exports.update = async (req,res)=>{
  try {
    const {status,assigned_to,resolution,satisfaction}=req.body;
    const resolved_at=status==='resolved'?new Date():null;
    await q('UPDATE helpdesk_tickets SET status=?,assigned_to=?,resolution=?,satisfaction=?,assigned_at=IF(? IS NOT NULL,NOW(),assigned_at),resolved_at=IF(? IS NOT NULL,NOW(),resolved_at) WHERE ticket_id=?',
      [status,assigned_to||null,resolution||null,satisfaction||null,assigned_to,resolved_at,req.params.id]);
    res.json({message:'Ticket updated'});
  } catch(e){res.status(500).json({message:e.message});}
};

exports.addComment = async (req,res)=>{
  try {
    const {message,is_internal}=req.body;
    if(!message) return res.status(400).json({message:'Message required'});
    await q('INSERT INTO helpdesk_comments (ticket_id,user_id,message,is_internal) VALUES (?,?,?,?)',
      [req.params.id,req.user.user_id,message,is_internal?1:0]);
    res.json({message:'Comment added'});
  } catch(e){res.status(500).json({message:e.message});}
};

exports.getComments = async (req,res)=>{
  try {
    const rows=await q(`SELECT c.*,u.full_name,u.role_id FROM helpdesk_comments c
      JOIN users u ON u.user_id=c.user_id WHERE c.ticket_id=? ORDER BY c.created_at ASC`,[req.params.id]);
    res.json(rows);
  } catch(e){res.status(500).json({message:e.message});}
};

exports.getStats = async (req,res)=>{
  try {
    const [s]=await q(`SELECT COUNT(*) AS total, SUM(status='open') AS open_count,
      SUM(status='in_progress') AS in_progress, SUM(status='resolved') AS resolved,
      AVG(satisfaction) AS avg_satisfaction FROM helpdesk_tickets`);
    res.json(s);
  } catch(e){res.status(500).json({message:e.message});}
};
