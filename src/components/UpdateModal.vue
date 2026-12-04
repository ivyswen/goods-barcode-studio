<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from "vue";
import { IS_TAURI } from "../utils/PlatformConstants";
import { copyTextToClipboard } from "../utils/exporter";
import {
  GITHUB_RELEASES_URL,
  UpdateCanceledError,
  formatByteSize,
  downloadAndInstallAppUpdate,
  type UpdateCheckResult,
  type UpdateDownloadProgress,
} from "../utils/updater";

const props = defineProps<{
  isOpen: boolean;
  currentVersion: string;
  checking: boolean;
  checkError: string;
  updateResult: UpdateCheckResult | null;
  autoCheckUpdate: boolean;
}>();

const emit = defineEmits<{
  (e: "close"): void;
  (e: "recheck"): void;
  (e: "skipVersion", version: string): void;
  (e: "toggleAutoCheck", enabled: boolean): void;
}>();

const isUpdating = ref<boolean>(false);
const downloadDetached = ref<boolean>(false);
const updateError = ref<string>("");
const updateNotice = ref<string>("");
const cancelNotice = ref<string>("");
const copiedReleaseUrl = ref<boolean>(false);
let activeAbortController: AbortController | null = null;
const progress = ref<UpdateDownloadProgress>({
  downloadedBytes: 0,
  totalBytes: null,
  percent: null,
  phase: "started",
});

const hasAvailableUpdate = computed<boolean>(
  () => props.updateResult?.status === "available" && props.updateResult.update !== null
);

const progressLabel = computed<string>(() => {
  if (progress.value.phase === "installing") {
    return "下载完成，正在验签并安装更新，即将自动重启…";
  }
  const downloaded = formatByteSize(progress.value.downloadedBytes);
  if (progress.value.totalBytes) {
    const total = formatByteSize(progress.value.totalBytes);
    return `正在下载安装包：${downloaded} / ${total} (${progress.value.percent ?? 0}%)`;
  }
  return `正在下载安装包：${downloaded}…`;
});

async function handleInstall(): Promise<void> {
  const update = props.updateResult?.update;
  if (!update || isUpdating.value || downloadDetached.value) return;

  activeAbortController?.abort();
  const controller = new AbortController();
  activeAbortController = controller;

  isUpdating.value = true;
  updateError.value = "";
  updateNotice.value = "";
  cancelNotice.value = "";
  progress.value = {
    downloadedBytes: 0,
    totalBytes: null,
    percent: null,
    phase: "started",
  };

  try {
    const result = await downloadAndInstallAppUpdate(
      update,
      (p) => {
        progress.value = p;
      },
      { signal: controller.signal }
    );
    if (!result.relaunched && result.warning) {
      updateNotice.value = result.warning;
    }
  } catch (err) {
    if (err instanceof UpdateCanceledError) {
      downloadDetached.value = true;
      cancelNotice.value = err.message;
    } else {
      console.error("自动更新失败:", err);
      const msg = err instanceof Error ? err.message : "下载或安装更新失败，请尝试手动前往 GitHub 下载。";
      if (msg.includes("超时")) {
        downloadDetached.value = true;
      }
      updateError.value = msg;
    }
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null;
      isUpdating.value = false;
    }
  }
}

function handleCancelDownload(): void {
  if (!isUpdating.value || progress.value.phase === "installing") return;
  activeAbortController?.abort();
}

function handleClose(): void {
  if (isUpdating.value && progress.value.phase === "installing") return;
  if (isUpdating.value) {
    activeAbortController?.abort();
  }
  emit("close");
}

onBeforeUnmount(() => {
  activeAbortController?.abort();
  activeAbortController = null;
});

function handleSkip(): void {
  const ver = props.updateResult?.version;
  if (!ver || isUpdating.value) return;
  emit("skipVersion", ver);
}

async function copyReleaseUrl(): Promise<void> {
  try {
    await copyTextToClipboard(GITHUB_RELEASES_URL);
    copiedReleaseUrl.value = true;
    setTimeout(() => {
      copiedReleaseUrl.value = false;
    }, 2000);
  } catch {
    // ignore
  }
}
</script>

<template>
  <div v-if="isOpen" class="modal-overlay" @click.self="handleClose">
    <div class="modal-card update-modal-card">
      <div class="modal-header">
        <div>
          <p class="eyebrow">GITHUB RELEASE AUTO-UPDATER</p>
          <h3>软件版本与自动更新</h3>
        </div>
        <button class="modal-close" :disabled="isUpdating && progress.phase === 'installing'" @click="handleClose">×</button>
      </div>

      <div class="modal-body">
        <div class="update-version-row">
          <span>当前版本：<code>v{{ currentVersion }}</code></span>
          <span v-if="hasAvailableUpdate && updateResult?.version" class="update-new-badge">
            发现新版本：v{{ updateResult.version }}
          </span>
        </div>

        <div v-if="!IS_TAURI" class="print-alert print-alert-warn">
          浏览器预览模式不支持应用内自动更新，请使用桌面客户端或前往 GitHub Releases 下载安装包。
        </div>

        <div v-else-if="checking" class="update-state-box">
          正在连接 GitHub Releases 检查最新版本…
        </div>

        <div v-else-if="checkError" class="print-alert print-alert-error">
          <strong>检查更新失败</strong>
          <p>{{ checkError }}</p>
        </div>

        <div v-else-if="hasAvailableUpdate && updateResult" class="update-available-box">
          <p class="update-meta-line" v-if="updateResult.date">
            发布时间：{{ updateResult.date }}
          </p>
          <div class="update-notes-box">
            <strong>更新日志</strong>
            <pre>{{ updateResult.body?.trim() || "包含功能优化与问题修复，建议升级到最新版本。" }}</pre>
          </div>
        </div>

        <div v-else class="update-state-box update-state-ok">
          当前已是最新版本（v{{ currentVersion }}）。
        </div>

        <div v-if="isUpdating" class="export-progress-wrap" style="margin-top: 14px;">
          <div class="progress-bar-bg">
            <div
              class="progress-bar-fill"
              :class="{ 'is-indeterminate': progress.percent === null }"
              :style="progress.percent !== null ? { width: `${progress.percent}%` } : undefined"
            ></div>
          </div>
          <div class="progress-info">
            <span>{{ progressLabel }}</span>
            <b v-if="progress.percent !== null">{{ progress.percent }}%</b>
            <b v-else>传输中</b>
          </div>
        </div>

        <div v-if="cancelNotice" class="print-alert print-alert-warn" style="margin-top: 12px;">
          <strong>已停止等待更新</strong>
          <p>{{ cancelNotice }}</p>
        </div>

        <div v-if="updateNotice" class="update-state-box update-state-ok" style="margin-top: 12px;">
          <strong>安装完成</strong>
          <p>{{ updateNotice }}</p>
        </div>

        <div v-if="updateError" class="print-alert print-alert-error" style="margin-top: 12px;">
          <strong>更新安装失败</strong>
          <p>{{ updateError }}</p>
        </div>

        <label v-if="IS_TAURI" class="checkbox-label" style="margin-top: 12px;">
          <input
            type="checkbox"
            :checked="props.autoCheckUpdate"
            @change="emit('toggleAutoCheck', ($event.target as HTMLInputElement).checked)"
          />
          <span>启动桌面应用时自动联网检查 GitHub 更新（可在内网/离线环境关闭）</span>
        </label>

        <div class="update-fallback-row">
          <span class="update-fallback-label" title="请下载带签名的 *-setup.exe 安装包">
            手动下载（请选 <code>*-setup.exe</code>）：
          </span>
          <div class="update-fallback-actions">
            <button
              type="button"
              class="btn-micro"
              title="复制 GitHub Releases 地址并在系统浏览器中打开"
              @click="copyReleaseUrl"
            >
              {{ copiedReleaseUrl ? "已复制地址" : "复制下载地址" }}
            </button>
            <a :href="GITHUB_RELEASES_URL" target="_blank" rel="noopener noreferrer">
              GitHub Releases
            </a>
          </div>
        </div>
      </div>

      <div class="modal-footer">
        <template v-if="hasAvailableUpdate">
          <button class="text-button" :disabled="isUpdating" @click="handleSkip" style="margin-right: auto;">
            跳过此版本
          </button>
          <button
            v-if="isUpdating && progress.phase !== 'installing'"
            class="button button-secondary"
            @click="handleCancelDownload"
          >
            停止等待
          </button>
          <button
            v-else
            class="button button-secondary"
            :disabled="isUpdating"
            @click="handleClose"
          >
            稍后提醒
          </button>
          <button class="button button-primary" :disabled="isUpdating || downloadDetached" @click="handleInstall">
            {{ isUpdating ? "正在更新中…" : downloadDetached ? "已停止等待（请重启后再试）" : "立即更新并重启" }}
          </button>
        </template>
        <template v-else>
          <button
            v-if="IS_TAURI"
            class="button button-secondary"
            :disabled="checking"
            @click="emit('recheck')"
          >
            {{ checking ? "检查中…" : "重新检查" }}
          </button>
          <button class="button button-primary" @click="handleClose">关闭</button>
        </template>
      </div>
    </div>
  </div>
</template>
