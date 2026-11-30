// Noticing when it is stuck on the screen (a lesson from Pet: a model with nothing stopping it
// loops, and each loop is a paid model call). Two things count as stuck:
//   - the same action (the same tool and input, a point within NEAR points of the last) has
//     already been tried twice in a row and neither changed anything on the screen;
//   - MAX_IDLE actions in a row, of any kind, changed nothing.
// Then the action is not done, and pi is told why. If it keeps going after being told several
// times, the run ends so the loop cannot run on.
export const NEAR = 15;
export const SAME_TRIES = 2;
export const MAX_IDLE = 6;
export const MAX_REFUSALS = 3;

// What identifies an action: its tool, its input apart from the point, and the point.
export function sameAction(name, params = {}) {
  const { x, y, toX, toY, ...rest } = params;
  return { name, key: JSON.stringify(rest, Object.keys(rest).sort()), x, y, toX, toY };
}

const near = (a, b) => a == null || b == null || Math.abs(a - b) <= NEAR;
export const isSame = (a, b) =>
  !!a && !!b && a.name === b.name && a.key === b.key && near(a.x, b.x) && near(a.y, b.y) && near(a.toX, b.toX) && near(a.toY, b.toY);

export class Stuck {
  constructor() {
    this.reset();
  }

  reset() {
    this.last = null;
    this.sameIdle = 0; // tries of `last` in a row that changed nothing
    this.idle = 0; // actions in a row that changed nothing
    this.refusals = 0;
  }

  // null to go ahead, or why not
  before(sig) {
    let why = null;
    if (isSame(sig, this.last) && this.sameIdle >= SAME_TRIES)
      why = `Not done: this same ${sig.name} was already tried ${this.sameIdle} times in a row and nothing on the screen changed.`;
    else if (this.idle >= MAX_IDLE) why = `Not done: the last ${this.idle} actions changed nothing on the screen.`;
    if (!why) return null;
    this.refusals++;
    return {
      text: `${why} Try another way (read_screen, a different control, the keyboard, a command), or tell Anoop what is in the way.`,
      repeats: this.sameIdle,
      terminate: this.refusals >= MAX_REFUSALS,
    };
  }

  after(sig, moved) {
    if (moved) {
      this.sameIdle = 0;
      this.idle = 0;
      this.refusals = 0;
    } else {
      this.sameIdle = isSame(sig, this.last) ? this.sameIdle + 1 : 1;
      this.idle++;
    }
    this.last = sig;
  }
}
