/**
 * Stacking-safe method patching, modelled on `monkey-around` by pjeby
 * (https://github.com/pjeby/monkey-around, MIT), which Tag Wrangler and many
 * other plugins use. Patches from several plugins on the same method stack:
 *
 * - each patch wraps the method that is there when it is installed;
 * - removing a patch that is still outermost puts back what it wrapped;
 * - removing a patch that another one has wrapped since turns it into a
 *   pass-through, which takes itself out once it is outermost again;
 * - so the original comes back only when every patch on it is gone.
 *
 * Unlike `monkey-around`, an inherited method is captured when the patch is
 * installed rather than looked up on the prototype on every call (removal
 * still uncovers it), and wrappers don't inherit the wrapped function's
 * properties. That keeps hot paths such as Sync's filter one call shorter.
 */

/** Any function: every function type is assignable to it. */
type AnyFunction = (...args: never[]) => unknown;
/** How a wrapped method is called: with whatever `this` and arguments its callers pass. */
type Method = (this: unknown, ...args: unknown[]) => unknown;

/** For each method to patch: a factory that gets the current method and returns its wrapper. */
export type Wrappers<O> = { [K in keyof O]?: O[K] extends AnyFunction ? (old: O[K]) => O[K] : never };

/** Patches the given methods of `obj`. Returns a function that removes every patch made by this call. */
export function around<O extends object>(obj: O, wrappers: Wrappers<O>): () => void {
  const factories = wrappers as unknown as Record<string, (old: Method) => Method>;
  const removers = Object.keys(factories).map((key) => patch(obj as Record<string, Method>, key, factories[key]));
  return () => {
    for (const remove of removers) remove();
  };
}

function patch(obj: Record<string, Method>, key: string, factory: (old: Method) => Method): () => void {
  const hadOwn = Object.hasOwn(obj, key);
  const original = obj[key];
  let current = factory(original);

  const wrapper = function (this: unknown, ...args: unknown[]): unknown {
    // A removed patch that is outermost again takes itself out.
    if (current === original && obj[key] === wrapper) remove();
    return current.apply(this, args);
  };
  obj[key] = wrapper;

  function remove(): void {
    if (obj[key] === wrapper) {
      if (hadOwn) obj[key] = original;
      else delete obj[key];
    }
    current = original;
  }
  return remove;
}
