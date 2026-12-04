const multer = require('multer');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Vercel serverless functions have a read-only code filesystem; only /tmp is writable.
const uploadDir = process.env.VERCEL
  ? path.join(os.tmpdir(), 'vendora-uploads')
  : process.env.PERSISTENT_DISK_PATH || path.join(__dirname, '..', 'uploads');

const ensureUploadDir = () => {
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }
};

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    try {
      ensureUploadDir();
      cb(null, uploadDir);
    } catch (err) {
      cb(err);
    }
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(file.originalname);
    cb(null, `${file.fieldname}-${uniqueSuffix}${ext}`);
  }
});

const fileFilter = (req, file, cb) => {
  const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml'];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only JPEG, PNG, WEBP, GIF and SVG images are allowed.'), false);
  }
};

const maxFileSize = process.env.VERCEL ? 4 * 1024 * 1024 : 5 * 1024 * 1024;

const upload = multer({
  storage,
  limits: { fileSize: maxFileSize },
  fileFilter,
});

module.exports = upload;
