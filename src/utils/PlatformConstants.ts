/**
 * 平台运行环境常量（集中管理跨平台/运行环境判断）
 */
export const IS_TAURI: boolean = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
