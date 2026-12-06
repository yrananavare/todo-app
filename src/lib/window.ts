import { getCurrentWindow } from "@tauri-apps/api/window";

export const windowApi = {
  onClose: (handler: () => void) =>
    getCurrentWindow().onCloseRequested(event => {
      event.preventDefault();
      handler();
    }),
  close: () => getCurrentWindow().destroy(),
};
