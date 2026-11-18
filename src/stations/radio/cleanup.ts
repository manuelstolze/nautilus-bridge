// A failure of a command the watcher relies on. The watcher logs it, removes
// its lock, and exits with code 1.
export class WatchStop extends Error {
  readonly subject: string;

  constructor(subject: string, message: string) {
    super(message);
    this.subject = subject;
  }
}
