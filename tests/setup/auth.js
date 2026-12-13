import jwt from "jsonwebtoken";
import { config } from "dotenv";
import path from "path";

config({ path: path.resolve(process.cwd(), ".env.test") });

export function makeAccessToken(userId, role = "BUYER", isVerified = true) {
  return jwt.sign(
    { id: userId, role, isVerified },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: "15m" }
  );
}

export function makeAuthHeader(userId, role = "BUYER", isVerified = true) {
  return `Bearer ${makeAccessToken(userId, role, isVerified)}`;
}
