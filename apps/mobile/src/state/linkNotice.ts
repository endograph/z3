import * as Atom from "effect/reactivity/Atom";

export const linkNoticeAtom = Atom.make<{
  readonly message: string;
  readonly action?: { readonly label: string; readonly onPress: () => void };
} | null>(null).pipe(Atom.keepAlive);
