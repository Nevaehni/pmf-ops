import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  agentTransferFolder,
  ensureAgentTransferFolder,
  listAgentTransferFolder,
  resolveUploadSource,
  setAgentTransferFolderForTests,
} from "../src/main/services/agentTransfers";

// upload_file reads a file on THIS machine and sends it to a server. The only
// files it may read are the ones the user put in the transfer folder, so
// everything below is about what does and does not count as "in it".

let base: string;
let folder: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "pmf-ops-transfers-"));
  folder = join(base, "PMF Ops");
  setAgentTransferFolderForTests(folder);
});
afterEach(() => {
  setAgentTransferFolderForTests(null);
  rmSync(base, { recursive: true, force: true });
});

describe("the transfer folder", () => {
  it("is created when first needed", async () => {
    expect(agentTransferFolder()).toBe(folder);
    expect(await ensureAgentTransferFolder()).toBe(folder);
    expect(await listAgentTransferFolder()).toEqual([]);
  });

  it("lists the files in it, not its folders", async () => {
    mkdirSync(join(folder, "site"), { recursive: true });
    writeFileSync(join(folder, "b.bin"), "abc");
    writeFileSync(join(folder, "a.txt"), "");
    expect(await listAgentTransferFolder()).toEqual([
      { name: "a.txt", size: 0 },
      { name: "b.bin", size: 3 },
    ]);
  });
});

describe("what an upload may read", () => {
  it("a file in the folder, by name or by its full path", async () => {
    mkdirSync(folder);
    writeFileSync(join(folder, "release.tar.gz"), Buffer.from([0, 1, 2, 255]));
    const byName = await resolveUploadSource("release.tar.gz");
    expect(byName).toMatchObject({ ok: true, size: 4 });
    expect(
      await resolveUploadSource(join(folder, "release.tar.gz")),
    ).toMatchObject({ ok: true, size: 4 });
  });

  it("a file in a folder inside it", async () => {
    mkdirSync(join(folder, "site"), { recursive: true });
    writeFileSync(join(folder, "site", "logo.png"), "x");
    expect(await resolveUploadSource("site/logo.png")).toMatchObject({
      ok: true,
    });
  });

  it("a file whose name merely starts with two dots", async () => {
    mkdirSync(folder);
    writeFileSync(join(folder, "..notes"), "x");
    expect(await resolveUploadSource("..notes")).toMatchObject({ ok: true });
  });

  it("not a file outside it, however it is named", async () => {
    mkdirSync(folder);
    writeFileSync(join(base, "secret"), "x");
    expect(await resolveUploadSource("../secret")).toMatchObject({ ok: false });
    expect(await resolveUploadSource(join(base, "secret"))).toMatchObject({
      ok: false,
    });
  });

  it("not a symlink in it that points outside", async () => {
    mkdirSync(folder);
    writeFileSync(join(base, "id_ed25519"), "key");
    symlinkSync(join(base, "id_ed25519"), join(folder, "innocent.txt"));
    const r = await resolveUploadSource("innocent.txt");
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(/not inside the transfer folder/);
  });

  it("not the folder itself, nor a folder in it", async () => {
    mkdirSync(join(folder, "site"), { recursive: true });
    expect((await resolveUploadSource(".")).ok).toBe(false);
    const r = await resolveUploadSource("site");
    expect(r.ok === false && r.error).toMatch(/not a file/);
  });

  it("says a missing file is missing, so the caller can say what is there", async () => {
    mkdirSync(folder);
    expect(await resolveUploadSource("nope.zip")).toMatchObject({
      ok: false,
      missing: true,
    });
    rmSync(folder, { recursive: true });
    expect(await resolveUploadSource("nope.zip")).toMatchObject({
      ok: false,
      missing: true,
    });
  });
});
