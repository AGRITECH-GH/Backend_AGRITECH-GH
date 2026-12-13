import { vi } from "vitest";

vi.mock("multer-storage-cloudinary", () => ({
  CloudinaryStorage: class {
    _handleFile(_req, file, cb) {
      file.stream.resume(); // multer waits until the file has been read
      file.path = `https://fake.cloudinary.com/${file.originalname}`;
      cb(null, { path: file.path, filename: file.originalname });
    }
    _removeFile(_req, _file, cb) {
      cb(null);
    }
  },
}));

const resend = vi.hoisted(() => ({
  send: vi.fn(async () => ({ data: { id: "email-id" }, error: null })),
}));
/** Every email the app sends goes through this mock. */
export const sendMail = resend.send;

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: resend.send };
  },
}));

vi.mock("pusher", () => ({
  default: class {
    trigger = vi.fn().mockResolvedValue({});
  },
}));

vi.mock("axios", () => ({
  default: {
    post: vi.fn(),
    get: vi.fn(),
  },
}));

// Mock the cloudinary instance used by the app for file uploads/deletions
vi.mock("../../src/config/cloudinary.js", () => ({
  default: {
    uploader: { destroy: vi.fn().mockResolvedValue({ result: "ok" }) },
  },
}));

// Mock the pushEvent helper so tests don't need real Pusher credentials
vi.mock("../../src/config/pusher.js", () => ({
  isPusherConfigured: () => true,
  getPusher: () => ({
    authorizeChannel: (socketId, channel) => ({ auth: `signed:${socketId}:${channel}` }),
  }),
  pushEvent: vi.fn().mockResolvedValue(undefined),
}));
