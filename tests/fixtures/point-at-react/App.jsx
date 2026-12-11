import { useEffect, useState } from "react";

/**
 * A small signed-in app in React's development build, for Point at's Part of the page journey
 * (tests/e2e/task-browser-part-pick.spec.ts): a sign-up form with fields the crewmate and the
 * page type into, three plans whose middle one sits at the page's centre, and a key panel whose
 * words, label and link carry what a pick must never send.
 */

// Assembled so no scanner reads this file as holding a key, as the unit tests do.
const KEY = ["github", "pat", "11FIXTURE0INVENTED0NOT0A0KEY0000000"].join("_");

function SubmitButton({ onSend }) {
  return (
    <button id="send" type="submit" className="primary" onClick={onSend}>
      Send
    </button>
  );
}

function SignUpForm() {
  const [ready, setReady] = useState("");
  const [thanks, setThanks] = useState("");
  useEffect(() => {
    const timer = setInterval(async () => setReady(await (await fetch("/ready")).text()), 200);
    return () => clearInterval(timer);
  }, []);
  return (
    <form id="sign-up" className="sign-up" onSubmit={(event) => event.preventDefault()}>
      <label>
        Name <input id="name" name="name" />
      </label>
      <label>
        Password <input id="password" name="password" type="password" />
      </label>
      <label>
        Promo code <input id="promo" name="promo" defaultValue="SPRING-4471" />
      </label>
      <div id="notes" contentEditable suppressContentEditableWarning />
      <SubmitButton onSend={() => setThanks(`Thanks, ${document.getElementById("name").value}`)} />
      <p id="ready">{ready}</p>
      <p id="out">{thanks}</p>
    </form>
  );
}

function Plan({ id, name }) {
  return (
    <div id={id} className="plan" data-plan={id} style={{ outline: "none" }}>
      <h2>{name}</h2>
      <button type="button" onClick={() => {}}>
        Choose {name}
      </button>
    </div>
  );
}

function KeyPanel() {
  return (
    <section className="keys" aria-label="Your key">
      <p id="key">{KEY}</p>
      <button id="copy-key" type="button" aria-label={`Copy ${KEY}`}>
        Copy
      </button>
      <a id="billing" href="/billing?access_token=tok-5f2a9c&plan=team#invoice">
        Billing
      </a>
    </section>
  );
}

export function App() {
  return (
    <main>
      <h1>Sign up</h1>
      <SignUpForm />
      <section className="plans" aria-label="Plans">
        <Plan id="basic" name="Basic" />
        <Plan id="team" name="Team" />
        <Plan id="enterprise" name="Enterprise" />
      </section>
      <KeyPanel />
    </main>
  );
}
