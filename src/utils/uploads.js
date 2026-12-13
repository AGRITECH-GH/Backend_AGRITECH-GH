import cloudinary from "../config/cloudinary.js";

/** An upload the caller can fix, such as a wrong file type. Answered with 400. */
export class UploadRejectedError extends Error {
  constructor(message) {
    super(message);
    this.name = "UploadRejectedError";
  }
}

/** Deletes files that were stored before the request was refused. */
export const discardUploads = async (files = []) => {
  const results = await Promise.allSettled(
    files.map((file) => cloudinary.uploader.destroy(file.filename)),
  );
  for (const { status, reason } of results) {
    if (status === "rejected") console.error("Discarding an upload failed:", reason);
  }
};
