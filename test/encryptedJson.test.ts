import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EncryptedJsonFile } from "../src/encryptedJson.js";

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "gw-enc-")), "state.enc");

describe("EncryptedJsonFile", () => {
  it("reads back what it wrote, and nothing before the first write", () => {
    const path = tmpFile();
    const file = new EncryptedJsonFile<{ hello: string }>("s3cret", path, "TEST_SECRET");
    expect(file.read()).toBeUndefined();
    file.write({ hello: "world" });
    expect(new EncryptedJsonFile("s3cret", path).read()).toEqual({ hello: "world" });
    expect(readFileSync(path, "utf8")).not.toContain("world");
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("refuses a wrong secret or a changed file", () => {
    const path = tmpFile();
    new EncryptedJsonFile("right", path).write({ a: 1 });
    expect(() => new EncryptedJsonFile("wrong", path, "TEST_SECRET")).toThrow(/wrong TEST_SECRET/);

    const saved = JSON.parse(readFileSync(path, "utf8")) as { data: string };
    const bytes = Buffer.from(saved.data, "base64");
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    writeFileSync(path, JSON.stringify({ ...saved, data: bytes.toString("base64") }));
    expect(() => new EncryptedJsonFile("right", path)).toThrow(/was changed/);
  });
});
