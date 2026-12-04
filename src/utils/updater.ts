/**
 * GitHub Releases 自动更新服务（基于 tauri-plugin-updater 与 Ed25519 验签）
 */
import { check, type Update, type DownloadEvent } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { IS_TAURI } from "./PlatformConstants";

export const SKIPPED_UPDATE_VERSION_KEY = "goods_barcode_skipped_update_version_v1";
export const GITHUB_RELEASES_URL = "https://github.com/ivyswen/goods-barcode-studio/releases/latest";

export interface UpdateCheckResult {
  status: "available" | "up-to-date" | "skipped" | "unsupported";
  update: Update | null;
  version?: string;
  currentVersion?: string;
  date?: string;
  body?: string;
}

export interface UpdateDownloadProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  phase: "started" | "downloading" | "installing";
}

export interface UpdateInstallResult {
  relaunched: boolean;
  warning?: string;
}

export const UPDATE_CHECK_TIMEOUT_MS = 15000;
export const UPDATE_DOWNLOAD_STALL_TIMEOUT_MS = 30000;

export class UpdateCanceledError extends Error {
  constructor(
    message: string = "已停止等待本次更新（若底层下载已启动，可能仍在后台继续；为防冲突本次会话已禁止重复发起更新，请重启应用后再试）。"
  ) {
    super(message);
    this.name = "UpdateCanceledError";
  }
}

export interface UpdateInstallOptions {
  stallTimeoutMs?: number;
  signal?: AbortSignal;
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * 判断发现的新版本是否应向用户提示
 */
export function shouldNotifyUpdate(
  remoteVersion: string,
  skippedVersion: string | null,
  includeSkipped: boolean
): boolean {
  if (!remoteVersion) return false;
  if (includeSkipped) return true;
  return skippedVersion !== remoteVersion;
}

/**
 * 格式化字节大小为人类可读字符串
 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getSkippedUpdateVersion(): string | null {
  try {
    return localStorage.getItem(SKIPPED_UPDATE_VERSION_KEY);
  } catch {
    return null;
  }
}

export function setSkippedUpdateVersion(version: string): void {
  try {
    localStorage.setItem(SKIPPED_UPDATE_VERSION_KEY, version);
  } catch (err) {
    console.warn("保存跳过版本号失败:", err);
  }
}

export function clearSkippedUpdateVersion(): void {
  try {
    localStorage.removeItem(SKIPPED_UPDATE_VERSION_KEY);
  } catch {
    // ignore
  }
}

/**
 * 检查 GitHub Releases 最新版本
 */
export async function checkForAppUpdate(
  includeSkipped: boolean = false,
  timeoutMs: number = UPDATE_CHECK_TIMEOUT_MS
): Promise<UpdateCheckResult> {
  if (!IS_TAURI) {
    return { status: "unsupported", update: null };
  }

  const update = await withTimeout(
    check(),
    timeoutMs,
    "检查更新超时，请检查网络连接或稍后重试。"
  );
  if (!update) {
    return { status: "up-to-date", update: null };
  }

  const skipped = getSkippedUpdateVersion();
  if (!shouldNotifyUpdate(update.version, skipped, includeSkipped)) {
    return {
      status: "skipped",
      update,
      version: update.version,
      currentVersion: update.currentVersion,
      date: update.date,
      body: update.body,
    };
  }

  return {
    status: "available",
    update,
    version: update.version,
    currentVersion: update.currentVersion,
    date: update.date,
    body: update.body,
  };
}

/**
 * 下载、验签、安装更新并重启应用
 */
export async function downloadAndInstallAppUpdate(
  update: Update,
  onProgress?: (progress: UpdateDownloadProgress) => void,
  options?: UpdateInstallOptions
): Promise<UpdateInstallResult> {
  const stallTimeoutMs = options?.stallTimeoutMs ?? UPDATE_DOWNLOAD_STALL_TIMEOUT_MS;
  const signal = options?.signal;
  if (signal?.aborted) {
    throw new UpdateCanceledError();
  }

  let downloadedBytes = 0;
  let totalBytes: number | null = null;
  let settled = false;
  let abandoned = false;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;

  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      signal?.removeEventListener("abort", onAbort);
    };

    const resetStallWatchdog = (): void => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        abandoned = true;
        cleanup();
        reject(new Error("下载更新超时（长时间未收到数据响应），请检查网络或手动前往 GitHub Releases 下载。"));
      }, stallTimeoutMs);
    };

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      abandoned = true;
      cleanup();
      reject(new UpdateCanceledError());
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    resetStallWatchdog();

    update
      .downloadAndInstall((event: DownloadEvent) => {
        if (settled || abandoned) return;

        if (event.event === "Started") {
          resetStallWatchdog();
          totalBytes = event.data.contentLength ?? null;
          downloadedBytes = 0;
          onProgress?.({
            downloadedBytes,
            totalBytes,
            percent: totalBytes ? 0 : null,
            phase: "started",
          });
        } else if (event.event === "Progress") {
          resetStallWatchdog();
          downloadedBytes += event.data.chunkLength;
          const percent =
            totalBytes && totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null;
          onProgress?.({
            downloadedBytes,
            totalBytes,
            percent,
            phase: "downloading",
          });
        } else if (event.event === "Finished") {
          if (stallTimer) {
            clearTimeout(stallTimer);
            stallTimer = null;
          }
          onProgress?.({
            downloadedBytes,
            totalBytes,
            percent: 100,
            phase: "installing",
          });
        }
      })
      .then(
        () => {
          if (settled || abandoned) return;
          settled = true;
          cleanup();
          resolve();
        },
        (err) => {
          if (settled || abandoned) return;
          settled = true;
          cleanup();
          reject(err);
        }
      );
  });

  // 双重保护：若已取消或超时离场，绝不清理跳过记录或触发重启
  if (abandoned) {
    throw new UpdateCanceledError();
  }

  clearSkippedUpdateVersion();
  try {
    await relaunch();
    return { relaunched: true };
  } catch (err) {
    console.warn("更新安装已完成，但自动重启失败:", err);
    return {
      relaunched: false,
      warning: "更新已下载并安装完成，但自动重启失败，请手动关闭并重新打开应用以生效。",
    };
  }
}
