// The desktop renderer entry: the screens come from packages/ui, on the desktop platform.
import { startUi } from "../../../packages/ui/src/main.tsx";
import { desktopPlatform } from "./desktop-platform.ts";

startUi(desktopPlatform(window.desktop));
