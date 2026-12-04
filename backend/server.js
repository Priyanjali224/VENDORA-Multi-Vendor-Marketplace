const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');
require('dotenv').config();

const { connectDB } = require('./config/db');
const errorHandler = require('./middleware/errorHandler');

// Route imports
const authRoutes = require('./routes/authRoutes');
const vendorRoutes = require('./routes/vendorRoutes');
const productRoutes = require('./routes/productRoutes');
const cartRoutes = require('./routes/cartRoutes');
const wishlistRoutes = require('./routes/wishlistRoutes');
const orderRoutes = require('./routes/orderRoutes');
const reviewRoutes = require('./routes/reviewRoutes');
const adminRoutes = require('./routes/adminRoutes');

const app = express();

// Required behind Render / Cloud load balancers for rate limiting and HTTPS header detection
app.set('trust proxy', 1);

// Security Headers with Helmet
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: false
}));

// Robust Production CORS Configuration
const allowedOrigins = [
  process.env.CLIENT_URL,
  'http://localhost:5173',
  'http://localhost:3000',
  'http://127.0.0.1:5173'
].filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    // Allow non-browser requests (e.g. mobile apps, curl, postman, health probes)
    if (!origin) return callback(null, true);

    // Allow explicitly defined origins
    if (allowedOrigins.indexOf(origin) !== -1) {
      return callback(null, true);
    }

    // Allow all Render deployment subdomains (e.g. https://*.onrender.com)
    if (/^https:\/\/.*\.onrender\.com$/.test(origin)) {
      return callback(null, true);
    }

    // Allow all Vercel deployment and preview subdomains (e.g. https://vendora-*.vercel.app)
    if (/^https:\/\/.*\.vercel\.app$/.test(origin)) {
      return callback(null, true);
    }

    // Allow all local dev
    if (process.env.NODE_ENV === 'development') {
      return callback(null, true);
    }

    return callback(new Error(`Origin ${origin} not allowed by CORS policy.`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
}));

// Rate Limiting (1,000 requests per 15 min window)
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { success: false, message: 'Too many requests from this IP, please try again after 15 minutes' }
});
app.use('/api', limiter);

// Body parsers
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Request Logging
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// Lazy cold-start initialization for serverless (Vercel) & server startup
let initPromise = null;
const ensureInitialized = async () => {
  if (mongoose.connection.readyState === 1) return;
  if (!initPromise) {
    initPromise = (async () => {
      try {
        const conn = await connectDB();
        if (conn && mongoose.connection.readyState === 1) {
          const seeder = require('./utils/seeder');
          await seeder.seedDataIfEmpty();
        } else {
          initPromise = null;
        }
      } catch (err) {
        initPromise = null;
        console.warn('Initial DB connection attempt deferred:', err.message);
      }
    })();
  }
  await initPromise;
};

app.use(async (req, res, next) => {
  if (
    req.path.startsWith('/api') ||
    req.path.startsWith('/uploads') ||
    req.path === '/health'
  ) {
    await ensureInitialized();
  }
  next();
});

// Serve uploaded static files: MongoDB GridFS (₹0 persistent cloud storage) + local disk fallback
const uploadsDir = process.env.VERCEL
  ? path.join(os.tmpdir(), 'vendora-uploads')
  : process.env.PERSISTENT_DISK_PATH || path.join(__dirname, 'uploads');

try {
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
} catch (err) {
  console.warn('Uploads directory init deferred:', err.message);
}

app.get('/uploads/:filename', async (req, res) => {
  const filename = req.params.filename;

  // 1. Try streaming from MongoDB GridFS if database is connected
  if (mongoose.connection.readyState === 1) {
    try {
      const db = mongoose.connection.db;
      const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'uploads' });
      const files = await bucket.find({ filename }).limit(1).toArray();

      if (files.length > 0) {
        const fileDoc = files[0];
        if (fileDoc.contentType) {
          res.set('Content-Type', fileDoc.contentType);
        }
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        return bucket.openDownloadStreamByName(filename).pipe(res);
      }
    } catch (err) {
      console.warn('GridFS read fallback:', err.message);
    }
  }

  // 2. Fall back to local disk (e.g. seeded sample media or offline dev)
  const localFilePath = path.join(uploadsDir, filename);
  if (fs.existsSync(localFilePath)) {
    return res.sendFile(localFilePath);
  }

  return res.status(404).json({ success: false, message: 'Image not found.' });
});

app.use('/uploads', express.static(uploadsDir));

// Health check handler - strictly evaluates mongoose.connection.readyState
const getHealthStatus = (req, res) => {
  const readyState = mongoose.connection.readyState;
  const states = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting'
  };
  const dbStatus = states[readyState] || 'disconnected';
  const isHealthy = readyState === 1;

  // Return HTTP 200 when connected, HTTP 503 Service Unavailable when DB is down
  res.status(isHealthy ? 200 : 503).json({
    status: isHealthy ? 'healthy' : 'degraded',
    service: 'VENDORA Multi-Vendor Marketplace API',
    environment: process.env.NODE_ENV || 'development',
    database: dbStatus,
    databaseReadyState: readyState,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime())
  });
};

// Both root /health and /api/health supported
app.get('/health', getHealthStatus);
app.get('/api/health', getHealthStatus);

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/vendor', vendorRoutes);
app.use('/api', productRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/admin', adminRoutes);

// Serve frontend static build in unified single-service deployment
const frontendDistPath = path.resolve(__dirname, '../frontend/dist');
if (fs.existsSync(frontendDistPath)) {
  app.use(express.static(frontendDistPath));

  // SPA fallback for all non-API GET routes
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads') || req.path === '/health') {
      return next();
    }
    res.sendFile(path.join(frontendDistPath, 'index.html'));
  });
}

// Centralized Error Handling Middleware
app.use(errorHandler);

const PORT = process.env.PORT || 5000;
const HOST = '0.0.0.0';

let server;

// Database connection & Server initialization
const startServer = async () => {
  server = app.listen(PORT, HOST, () => {
    console.log(`🚀 VENDORA REST API Server running in ${process.env.NODE_ENV || 'development'} mode on ${HOST}:${PORT}`);
    console.log(`🌐 Health Check: http://${HOST}:${PORT}/health`);
  });

  await ensureInitialized();
};

if (require.main === module && !process.env.VERCEL) {
  startServer();
}

app.app = app;
app.startServer = startServer;

module.exports = app;
