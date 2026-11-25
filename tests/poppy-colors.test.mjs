import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { cssColorHex } from "../src/components/unique/poppy-field/poppy-3d-sprites.ts";
import { oklchToHex } from "../src/components/unique/poppy-field/poppy3d.ts";

test("poppy centres keep their dark colour after production CSS minification", () => {
  const expected = oklchToHex(0.2, 0.06, 30);
  globalThis.document = { documentElement: {} };
  let value;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => value });
  try {
    for (value of ["oklch(0.2 0.06 30)", "oklch(.2 .06 30)", "oklch(20% .06 30)", "#240804", ""]) {
      const hex = cssColorHex("--color-poppy-centre", "oklch(0.2 0.06 30)");
      assert.equal(hex, value.startsWith("#") ? value : expected);
      assert.notEqual(new THREE.Color(hex).getHexString(), "ffffff");
    }
  } finally {
    delete globalThis.document;
    delete globalThis.getComputedStyle;
  }
});
