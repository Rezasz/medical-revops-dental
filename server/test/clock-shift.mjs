// Tests only (PM consult 19). Loaded into every Node process of a run with
//   CLOCK_SHIFT_TO=<ISO time> NODE_OPTIONS=--import=file://<repo>/server/test/clock-shift.mjs
// it starts the clock at CLOCK_SHIFT_TO and lets it run from there, so a suite runs at another date. A test that
// passes today and fails here depends on the real date. Without CLOCK_SHIFT_TO it changes nothing.
const target = process.env.CLOCK_SHIFT_TO;
if (target) {
  const RealDate = globalThis.Date;
  const offset = RealDate.parse(target) - RealDate.now();
  if (!Number.isFinite(offset)) throw new Error('CLOCK_SHIFT_TO is not a time');
  class ShiftedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }
    static now() {
      return RealDate.now() + offset;
    }
    // A Date made by native code is still a Date.
    static [Symbol.hasInstance](value) {
      return value instanceof RealDate;
    }
  }
  // Date() called without new answers a string, as the real one does.
  globalThis.Date = new Proxy(ShiftedDate, { apply: () => new RealDate(RealDate.now() + offset).toString() });
}
