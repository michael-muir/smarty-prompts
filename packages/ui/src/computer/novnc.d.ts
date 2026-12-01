// Types for the parts of noVNC (@novnc/novnc, which ships none) the live view uses (issue 107).
declare module "@novnc/novnc" {
  export interface RfbOptions {
    shared?: boolean;
    credentials?: { password?: string; username?: string; target?: string };
    wsProtocols?: string[];
  }

  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: RfbOptions);
    /** Mouse and keys don't reach the desktop while true. */
    viewOnly: boolean;
    /** Scales the desktop to fit its element. */
    scaleViewport: boolean;
    /** Takes keyboard focus on a click inside the desktop. */
    focusOnClick: boolean;
    /** The CSS background around a scaled desktop. */
    background: string;
    focus(options?: FocusOptions): void;
    blur(): void;
    disconnect(): void;
    sendCredentials(credentials: { password: string }): void;
  }
}
