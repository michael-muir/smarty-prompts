// Chats to open (issue 177): a notification tapped or a smartyprompts://bot link, possibly before the UI is up. The
// last one waits until something listens.
type Listener = (botId: string, entryId?: string) => void;

export class OpenChats {
  private readonly listeners = new Set<Listener>();
  private pending: { botId: string; entryId?: string } | undefined;

  open(botId: string, entryId?: string): void {
    if (this.listeners.size === 0) {
      this.pending = { botId, ...(entryId ? { entryId } : {}) };
      return;
    }
    for (const l of this.listeners) l(botId, entryId);
  }

  listen(listener: Listener): () => void {
    this.listeners.add(listener);
    const waiting = this.pending;
    this.pending = undefined;
    if (waiting) listener(waiting.botId, waiting.entryId);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
