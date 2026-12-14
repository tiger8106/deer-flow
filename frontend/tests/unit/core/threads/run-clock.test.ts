import { afterEach, expect, rs, test } from "@rstest/core";

import { readRunStart, rememberRunStart } from "@/core/threads/run-clock";

afterEach(() => {
  rs.unstubAllGlobals();
});

function setup() {
  const items = new Map<string, string>();
  rs.stubGlobal("window", {
    sessionStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
    },
    dispatchEvent: rs.fn(),
  });
  return items;
}

test("a reconnect preserves the original start without carrying it to another run", () => {
  const items = setup();
  items.set("lg:stream:a", "first");
  items.set("lg:stream:b", "other");
  rememberRunStart("a", "first", 1000);
  rememberRunStart("b", "other", 2000);
  rememberRunStart("a", "first", 3000);
  expect(readRunStart("a")).toBe(1000);
  expect(readRunStart("b")).toBe(2000);
  items.set("lg:stream:a", "next");
  expect(readRunStart("a")).toBeNull();
  rememberRunStart("a", "next", 4000);
  rememberRunStart("a", "first", 1000);
  expect(readRunStart("a")).toBe(4000);
  items.delete("lg:stream:a");
  expect(readRunStart("a")).toBeNull();
});

test("bad metadata and unavailable storage leave the local timer usable", () => {
  const items = setup();
  items.set("lg:stream:a", "first");
  items.set("deer-flow:run-clock:a", "invalid");
  rememberRunStart("a", "first", Number.NaN);
  expect(readRunStart("a")).toBeNull();
  rememberRunStart("a", "first", 1000);
  expect(readRunStart("a")).toBe(1000);
  rs.stubGlobal("window", {
    get sessionStorage() {
      throw new Error("disabled");
    },
  });
  expect(readRunStart("a")).toBeNull();
  expect(() => rememberRunStart("a", "first", 1000)).not.toThrow();
});
