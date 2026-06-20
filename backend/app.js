/**
 * app.js — Express Application v6.0 FIXED
 * CORS fixed: allow all origins for local file:// development.
 * In production set CORS_ORIGIN env var to your domain.
 */
const express = require('express');
const cors    = require('cors');
const path    = require('path');
const app     = express();

// ── CORS — allow all origins in dev, restrict in production ──
const corsOptions = {
  origin: process.env.CORS_ORIGIN || '*',
  methods: ['GET','POST','PUT','PATCH','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization'],
  credentials: false
};
app.use(cors(corsOptions));
app.options('*', cors(corsOptions)); // pre-flight for all routes

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));
app.use('/uploads', require('express').static(path.join(__dirname, 'uploads')));

// ── Routes ───────────────────────────────────────────────────
app.use('/api/auth',         require('./routes/authRoutes'));
app.use('/api/tasks',        require('./routes/taskRoutes'));
app.use('/api/reports',      require('./routes/reportRoutes'));
app.use('/api/chat',         require('./routes/chatRoutes'));
app.use('/api/upload',       require('./routes/uploadRoutes'));
app.use('/api/analytics',    require('./routes/analyticsRoutes'));
app.use('/api/achievements', require('./routes/achievementRoutes'));
app.use('/api/suggestions',  require('./routes/suggestionRoutes'));
app.use('/api/admin',        require('./routes/adminRoutes'));
app.use('/api/dashboard',    require('./routes/dashboardRoutes'));  // v7.0
app.use('/api/meetings',     require('./routes/meetingRoutes'));       // v7.0 meetings
app.use('/api/cab',          require('./routes/cabRoutes'));           // v7.0 cab booking
app.use('/api/settings',     require('./routes/settingsRoutes'));     // v8.0 settings center
app.use('/api/tax',          require('./routes/taxRoutes'));          // v8.0 income tax portal
app.use('/api/loans',        require('./routes/loanRoutes'));         // v8.0 loan portal
app.use('/api/safety',       require('./routes/safetyRoutes'));       // v8.0 women safety
app.use('/api/grades',       require('./routes/gradesRoutes'));       // v9.0 employee grades & career
app.use('/api/transfers',    require('./routes/transferRoutes'));     // v9.0 family & transfer
app.use('/api/benefits',     require('./routes/benefitsRoutes'));     // v9.0 employee benefits
app.use('/api/banking',      require('./routes/bankingRoutes'));      // v9.0 banking details
app.use('/api/announcements',require('./routes/announcementsRoutes'));// v11.0 notice board
app.use('/api/performance',  require('./routes/performanceRoutes')); // v11.0 performance reviews
app.use('/api/helpdesk',     require('./routes/helpdeskRoutes'));     // v11.0 IT helpdesk
app.use('/api/assets',       require('./routes/assetsRoutes'));       // v11.0 asset management
app.use('/api/training',     require('./routes/trainingRoutes'));     // v11.0 training & learning
app.use('/api/onboarding',   require('./routes/onboardingRoutes'));   // v11.0 onboarding checklist

// ── Health check ─────────────────────────────────────────────
app.get('/', (req, res) => res.json({
  message: 'Workforce Intelligence API v8.0 ✅',
  version: '8.0.0',
  status: 'running',
  new_in_v8: ['Settings Center','Income Tax Portal','Loan Portal','Women Safety Module','Office Locations','Company Policies']
}));

// ── Global error handler ─────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ message: 'Internal server error', error: err.message });
});

module.exports = app;
