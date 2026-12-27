export class CreditTracker {
  private credits: number;

  constructor(public readonly maxCredits = 2) {
    this.credits = maxCredits;
  }

  get available(): number {
    return this.credits;
  }

  canSend(): boolean {
    return this.credits > 0;
  }

  consume(): boolean {
    if (this.credits <= 0) return false;
    this.credits -= 1;
    return true;
  }

  ack(grantedCredits: number): void {
    this.credits = Math.min(this.maxCredits, this.credits + Math.max(0, grantedCredits));
  }
}
