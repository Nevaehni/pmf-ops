import { app } from "electron";
import { join, relative, isAbsolute, sep } from "node:path";
import { mkdir, readdir, realpath, stat } from "node:fs/promises";

/**
 * The one folder on this machine that agents may move files in and out of.
 *
 * download_file and upload_file copy binary files between a server and this
 * machine, and this machine is the one place the bridge otherwise never
 * touches: the vault file, the policy store and the audit log are all on this
 * disk (see localFiles.ts, which is kept off the bridge for that reason). So
 * the local end of a transfer is not a path the agent picks. A download is
 * created inside this folder under a name the agent cannot steer outside it,
 * and an upload may only read a file that is inside it.
 *
 * That makes the folder the user's statement of what they are sharing: they
 * put a file here for an agent to send, and find here what an agent fetched.
 * It is `Downloads/PMF Ops`, because that is where a person looks for a file
 * they asked for, and it is created the first time it is needed.
 */
let override: string | null = null;

/** Tests point the folder at a temporary directory. */
export function setAgentTransferFolderForTests(dir: string | null): void {
  override = dir;
}

export function agentTransferFolder(): string {
  return override ?? join(app.getPath("downloads"), "PMF Ops");
}

export async function ensureAgentTransferFolder(): Promise<string> {
  const dir = agentTransferFolder();
  await mkdir(dir, { recursive: true });
  return dir;
}

export interface TransferFolderEntry {
  name: string;
  size: number;
}

/** The files directly inside the folder, for an error that names what is there. */
export async function listAgentTransferFolder(
  limit = 50,
): Promise<TransferFolderEntry[]> {
  const dir = agentTransferFolder();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: TransferFolderEntry[] = [];
  for (const name of names.sort((a, b) => a.localeCompare(b))) {
    if (out.length >= limit) break;
    try {
      const st = await stat(join(dir, name));
      if (st.isFile()) out.push({ name, size: st.size });
    } catch {
      /* gone, or unreadable: not offered */
    }
  }
  return out;
}

/**
 * Resolve the file an upload names to a real path inside the transfer folder,
 * or say why not.
 *
 * `name` is relative to the folder (`backup.tar.gz`, `site/index.html`). An
 * absolute path is accepted only when it already points inside the folder,
 * since that is what an agent echoing a download's result will send.
 *
 * Both the folder and the file go through realpath before they are compared,
 * so a symlink inside the folder that points at ~/.ssh/id_ed25519 resolves to
 * where it really is and is refused, as is `..`.
 */
export async function resolveUploadSource(
  name: string,
): Promise<
  | { ok: true; path: string; size: number }
  | { ok: false; error: string; missing?: boolean }
> {
  const dir = agentTransferFolder();
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, error: "No file was named." };
  let root: string;
  try {
    root = await realpath(dir);
  } catch {
    return {
      ok: false,
      missing: true,
      error: `The transfer folder ${dir} does not exist yet, so there is nothing in it to upload.`,
    };
  }
  const candidate = isAbsolute(trimmed) ? trimmed : join(dir, trimmed);
  let real: string;
  try {
    real = await realpath(candidate);
  } catch {
    return {
      ok: false,
      missing: true,
      error: `There is no file called "${trimmed}" in the transfer folder ${dir}.`,
    };
  }
  const rel = relative(root, real);
  if (rel === "" || isAbsolute(rel) || rel.split(sep).includes("..")) {
    return {
      ok: false,
      error:
        `"${trimmed}" is not inside the transfer folder ${dir}. Agents can only upload files from that folder; ` +
        "ask the user to copy the file there first.",
    };
  }
  const st = await stat(real);
  if (!st.isFile())
    return {
      ok: false,
      error: `"${trimmed}" is not a file. Folders are not uploaded; upload the files in it one by one.`,
    };
  return { ok: true, path: real, size: st.size };
}
