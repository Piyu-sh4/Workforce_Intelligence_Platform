const db = require('../config/db');
const q = (sql,p)=>new Promise((r,j)=>db.query(sql,p||[],(e,res)=>e?j(e):r(res)));

exports.getCourses = async (req,res)=>{
  try {
    const {category}=req.query;
    const sql=category
      ?'SELECT * FROM training_courses WHERE category=? ORDER BY is_mandatory DESC,title'
      :'SELECT * FROM training_courses ORDER BY is_mandatory DESC,category,title';
    res.json(await q(sql,category?[category]:[]));
  } catch(e){res.status(500).json({message:e.message});}
};

exports.getMyEnrollments = async (req,res)=>{
  try {
    const rows=await q(`SELECT e.*,c.title,c.category,c.format,c.duration_mins,c.is_mandatory,c.provider
      FROM training_enrollments e JOIN training_courses c ON c.course_id=e.course_id
      WHERE e.user_id=? ORDER BY e.enrolled_at DESC`,[req.user.user_id]);
    res.json(rows);
  } catch(e){res.status(500).json({message:e.message});}
};

exports.enroll = async (req,res)=>{
  try {
    const {course_id}=req.body;
    if(!course_id) return res.status(400).json({message:'course_id required'});
    await q('INSERT IGNORE INTO training_enrollments (user_id,course_id) VALUES (?,?)',[req.user.user_id,course_id]);
    res.json({message:'Enrolled successfully'});
  } catch(e){res.status(500).json({message:e.message});}
};

exports.updateProgress = async (req,res)=>{
  try {
    const {progress_pct,status,score}=req.body;
    const completed_at=(status==='completed'||progress_pct>=100)?new Date():null;
    await q('UPDATE training_enrollments SET progress_pct=?,status=?,score=?,completed_at=? WHERE user_id=? AND course_id=?',
      [progress_pct||0,status||'in_progress',score||null,completed_at,req.user.user_id,req.params.courseId]);
    res.json({message:'Progress updated'});
  } catch(e){res.status(500).json({message:e.message});}
};

exports.createCourse = async (req,res)=>{
  try {
    const {title,description,category,format,duration_mins,provider,url,is_mandatory,target_grades}=req.body;
    if(!title) return res.status(400).json({message:'Title required'});
    const r=await q('INSERT INTO training_courses (title,description,category,format,duration_mins,provider,url,is_mandatory,target_grades,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [title,description||null,category||'technical',format||'video',duration_mins||0,provider||null,url||null,is_mandatory?1:0,target_grades||'all',req.user.user_id]);
    res.json({message:'Course created',course_id:r.insertId});
  } catch(e){res.status(500).json({message:e.message});}
};

exports.getAllEnrollments = async (req,res)=>{
  try {
    const rows=await q(`SELECT e.*,u.full_name,u.email,c.title,c.category,c.is_mandatory
      FROM training_enrollments e JOIN users u ON u.user_id=e.user_id
      JOIN training_courses c ON c.course_id=e.course_id ORDER BY c.title,u.full_name`);
    res.json(rows);
  } catch(e){res.status(500).json({message:e.message});}
};

exports.getStats = async (req,res)=>{
  try {
    const [s]=await q(`SELECT COUNT(DISTINCT e.user_id) AS learners,
      COUNT(*) AS enrollments, SUM(e.status='completed') AS completions,
      AVG(e.score) AS avg_score FROM training_enrollments e`);
    const mandatory=await q(`SELECT c.title,COUNT(e.user_id) AS enrolled,
      SUM(e.status='completed') AS completed FROM training_courses c
      LEFT JOIN training_enrollments e ON e.course_id=c.course_id
      WHERE c.is_mandatory=1 GROUP BY c.course_id`);
    res.json({...s,mandatory_courses:mandatory});
  } catch(e){res.status(500).json({message:e.message});}
};
