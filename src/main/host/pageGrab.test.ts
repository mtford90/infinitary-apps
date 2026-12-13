import { describe, expect, it } from "vitest";
import { stackSource } from "./pageGrab";

/**
 * Intent: the approved element-grab plan - each pick sends the React component and source
 * file that drew it. React 19 keeps no source on a component; its development build keeps the
 * stack of the call that made the element, which the host reads as V8 formats it.
 */
describe("the source file a React 19 development page's element names", () => {
  it("takes the first frame in the page's own code, past React's and the bundler's", () => {
    const vite = [
      "Error: react-stack-top-frame",
      "    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1a2b3c4d:250:30)",
      "    at SignUpForm (http://localhost:5173/src/pages/SignUp.jsx?t=1765480000000:41:7)",
      "    at App (http://localhost:5173/src/App.jsx:88:21)",
    ].join("\n");
    expect(stackSource(vite)).toBe("src/pages/SignUp.jsx:41:7");
    const webpack = [
      "Error: react-stack-top-frame",
      "    at react-stack-bottom-frame (webpack-internal:///(app-pages-browser)/./node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.development.js:22428:20)",
      "    at SubmitButton (webpack-internal:///./src/components/SubmitButton.tsx:12:5)",
    ].join("\n");
    expect(stackSource(webpack)).toBe("src/components/SubmitButton.tsx:12:5");
  });

  it("names nothing where every frame is React's or a dependency's", () => {
    expect(
      stackSource(
        [
          "Error: react-stack-top-frame",
          "    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1a2b3c4d:250:30)",
          "    at Link (http://localhost:5173/node_modules/.vite/deps/react-router-dom.js?v=1a2b3c4d:5210:3)",
        ].join("\n"),
      ),
    ).toBe("");
  });
});
