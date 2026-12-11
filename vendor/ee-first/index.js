// on-finished calls this to learn which of several events fires first. `stuff` is a list
// of [emitter, event, event, ...]; the first event to fire removes every listener and
// calls done(err, emitter, event, args), where err is the first argument of an "error"
// event. The returned function replaces `done`; its `cancel` removes the listeners.
module.exports = function first(stuff, done) {
  if (!Array.isArray(stuff)) {
    throw new TypeError("arg must be an array of [ee, events...] arrays");
  }
  const listeners = [];
  const cancel = () => {
    for (const { emitter, event, listener } of listeners) emitter.removeListener(event, listener);
  };
  for (const entry of stuff) {
    if (!Array.isArray(entry) || entry.length < 2) {
      throw new TypeError("each array member must be [ee, events...]");
    }
    const [emitter, ...events] = entry;
    for (const event of events) {
      const listener = (...args) => {
        cancel();
        done(event === "error" ? args[0] : null, emitter, event, args);
      };
      emitter.on(event, listener);
      listeners.push({ emitter, event, listener });
    }
  }
  const thunk = (fn) => {
    done = fn;
  };
  thunk.cancel = cancel;
  return thunk;
};
