import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

interface FileFormat {
  v: 1;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

/**
 * One JSON value kept in a file, encrypted with AES-256-GCM. The key comes from a secret through
 * scrypt with a random salt saved in the file; the secret itself is never saved. GCM also detects
 * any change to the file, so a tampered or wrongly-keyed file fails to open instead of reading junk.
 */
export class EncryptedJsonFile<T> {
  private readonly salt: Buffer;
  private readonly key: Buffer;

  /** `secretName` is only for error messages, e.g. "GATEWAY_PASSPHRASE". */
  constructor(
    secret: string,
    readonly path: string,
    private readonly secretName = "secret",
  ) {
    if (!secret) throw new Error(`The encrypted file ${path} needs a ${secretName}.`);
    this.salt = existsSync(path) ? Buffer.from(this.readFile().salt, "base64") : randomBytes(16);
    this.key = scryptSync(secret, this.salt, 32);
    this.read(); // fail now, not later, if the secret is wrong
  }

  /** The saved value, or undefined if nothing was saved yet. */
  read(): T | undefined {
    if (!existsSync(this.path)) return undefined;
    const file = this.readFile();
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(file.iv, "base64"));
      decipher.setAuthTag(Buffer.from(file.tag, "base64"));
      const plain = Buffer.concat([decipher.update(Buffer.from(file.data, "base64")), decipher.final()]);
      return JSON.parse(plain.toString("utf8")) as T;
    } catch {
      throw new Error(`Can't open ${this.path}: wrong ${this.secretName}, or the file was changed.`);
    }
  }

  write(value: T): void {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    const file: FileFormat = {
      v: 1,
      salt: this.salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    };
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(file), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path); // all or nothing: a crash never leaves half a file
  }

  private readFile(): FileFormat {
    return JSON.parse(readFileSync(this.path, "utf8")) as FileFormat;
  }
}
