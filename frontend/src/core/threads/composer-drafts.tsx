"use client";

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useAuth } from "@/core/auth/AuthProvider";

type Draft = { text: string; files: File[] };
type DraftStore = {
  drafts: Map<string, Draft>;
  editors: Map<string, (draft: Draft) => void>;
};

const DraftContext = createContext<DraftStore | null>(null);

// Keep File references only for this signed-in workspace. Blob URLs belong
// to the current editor and are revoked by PromptInputProvider on unmount.
export function ComposerDraftProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return <DraftSession key={user?.id}>{children}</DraftSession>;
}

function DraftSession({ children }: { children: ReactNode }) {
  const [store] = useState<DraftStore>(() => ({
    drafts: new Map(),
    editors: new Map(),
  }));
  return (
    <DraftContext.Provider value={store}>{children}</DraftContext.Provider>
  );
}

export function useDiscardDraft() {
  const store = useContext(DraftContext);
  return useCallback(
    (threadId: string) => {
      store?.drafts.delete(threadId);
    },
    [store],
  );
}

function sameFiles(a: File[], b: File[]) {
  return a.length === b.length && a.every((file, index) => file === b[index]);
}

type Editor = {
  textInput: { value: string; setInput: (text: string) => void };
  attachments: {
    files: { file?: File }[];
    clear: () => void;
    add: (files: File[]) => void;
  };
};

export function useComposerDraft(key: string | undefined, editor: Editor) {
  const store = useContext(DraftContext);
  const { textInput, attachments } = editor;
  const text = textInput.value;
  const files = useMemo(
    () => attachments.files.flatMap((part) => (part.file ? [part.file] : [])),
    [attachments.files],
  );
  const binding = useRef<{ store: DraftStore; key: string } | null>(null);

  useLayoutEffect(
    () => () => {
      binding.current = null;
    },
    [key, store],
  );

  useLayoutEffect(() => {
    if (!store || !key) return;
    const restore = (draft: Draft) => {
      if (draft.text !== text) textInput.setInput(draft.text);
      if (!sameFiles(draft.files, files)) {
        attachments.clear();
        attachments.add(draft.files);
      }
    };
    store.editors.set(key, restore);
    if (binding.current?.store !== store || binding.current.key !== key) {
      binding.current = { store, key };
      // Do not write the empty first render over the previous draft.
      restore(store.drafts.get(key) ?? { text: "", files: [] });
    } else if (text || files.length) {
      store.drafts.set(key, { text, files });
    } else {
      store.drafts.delete(key);
    }
    return () => {
      store.editors.delete(key);
    };
  }, [store, key, text, files, attachments, textInput]);

  // Upload completion may arrive after navigating away and back. Clear only
  // the submitted values, never the new text or files added in the meantime.
  return useCallback(() => {
    if (!store || !key) return;
    const current = store.drafts.get(key);
    if (!current) return;
    const remaining = {
      text: current.text === text ? "" : current.text,
      files: current.files.filter((file) => !files.includes(file)),
    };
    if (remaining.text || remaining.files.length)
      store.drafts.set(key, remaining);
    else store.drafts.delete(key);
    store.editors.get(key)?.(remaining);
  }, [store, key, text, files]);
}
