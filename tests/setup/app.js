import { config } from "dotenv";
import path from "path";
config({ path: path.resolve(process.cwd(), ".env.test") });

import request from "supertest";
import app from "../../src/app.js";

export const api = request(app);
