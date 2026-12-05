import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";

export const windowApi = {
  onClose: (handler: () => void) => listen("cue-close-requested", handler),
  close: () => getCurrentWindow().destroy(),
};
