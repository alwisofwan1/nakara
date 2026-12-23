/** Conversations Nakara works on now, whatever their runs say; a delete waits (#237). */
export class ConversationHolds {
  private readonly counts = new Map<number, number>();

  /** Hold a Conversation; returns the release, which counts once however often it is called. */
  hold(conversationId: number): () => void {
    this.counts.set(conversationId, (this.counts.get(conversationId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.counts.get(conversationId) ?? 1) - 1;
      if (left > 0) this.counts.set(conversationId, left);
      else this.counts.delete(conversationId);
    };
  }

  held(conversationId: number): boolean {
    return this.counts.has(conversationId);
  }
}
