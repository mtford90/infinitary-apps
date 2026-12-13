import { randomUUID } from "node:crypto";
import type {
  LivePageNotice,
  LivePageProgramOrder,
  LivePageProgramReply,
  LivePageSideEffect,
} from "@shared/livePageProgram";
import type { LivePages, LivePageViewport } from "./registry";

type HeldPage = {
  browser: string;
  generation: string;
  parent?: string;
  connection: AbortSignal;
  offered: boolean;
  ready: boolean;
  accepted: Promise<boolean>;
  prepared: Promise<boolean>;
  finishPreparation: (ready: boolean) => void;
  forget: () => void;
};

/** Receives orders only from BesideWindow's current authenticated local-door connection. */
export function pageOrders(pages: LivePages, electronAgent: () => string, eligible: () => boolean) {
  const held = new Map<string, HeldPage>();
  const current = (page: HeldPage): boolean =>
    !page.connection.aborted && held.get(page.generation) === page;
  const unhold = (page: HeldPage): boolean => {
    if (held.get(page.generation) !== page) return false;
    held.delete(page.generation);
    page.finishPreparation(false);
    page.connection.removeEventListener("abort", page.forget);
    for (const child of held.values()) if (child.parent === page.generation) child.forget();
    return true;
  };
  const hold = (
    browser: string,
    generation: string,
    connection: AbortSignal,
    parent?: string,
  ): HeldPage => {
    let finishPreparation: (ready: boolean) => void = () => undefined;
    const prepared = parent
      ? new Promise<boolean>((resolve) => {
          finishPreparation = resolve;
        })
      : Promise.resolve(true);
    const page: HeldPage = {
      browser,
      generation,
      connection,
      offered: false,
      ready: !parent,
      accepted: Promise.resolve(true),
      prepared,
      finishPreparation,
      ...(parent ? { parent } : {}),
      forget: () => {
        if (unhold(page)) void pages.close(generation);
      },
    };
    held.set(generation, page);
    connection.addEventListener("abort", page.forget, { once: true });
    return page;
  };
  return (
    order: LivePageProgramOrder,
    connection: AbortSignal,
    reply: (reply: LivePageProgramReply) => Promise<boolean>,
  ): void => {
    const { browser, generation } = order;
    const binding = { browser, generation };
    const previous = held.get(generation);
    if (order.kind === "close") {
      if (previous?.browser === browser && previous.connection === connection) previous.forget();
      return;
    }
    if (order.kind === "effect") {
      if (
        !previous ||
        previous.browser !== browser ||
        previous.connection !== connection ||
        !current(previous)
      )
        return;
      const result = (outcome: Awaited<ReturnType<LivePages["effect"]>>): void => {
        if (!current(previous)) return;
        void reply({ ...binding, kind: "effect-result", call: order.call, result: outcome }).catch(
          () => undefined,
        );
      };
      if (order.effect.kind === "prepared") {
        if (!previous.offered || !previous.parent) {
          result({ ok: false, code: "page-not-offered" });
          return;
        }
        previous.ready = true;
        previous.finishPreparation(true);
        result({ ok: true });
        return;
      }
      void pages
        .effect(generation, order.effect)
        .then(result, () => result({ ok: false, code: "effect-failed" }));
      return;
    }
    if (connection.aborted || previous || !eligible()) {
      void reply({ kind: "refused", ...binding }).catch(() => undefined);
      return;
    }
    const parent = hold(browser, generation, connection);
    const offer = async (
      page: HeldPage,
      endpoint: Promise<{ endpoint: string }>,
    ): Promise<void> => {
      try {
        const result = await endpoint;
        if (!(await page.accepted) || !current(page)) return;
        page.offered = true;
        await reply({ kind: "opened", browser, generation: page.generation, ...result });
      } catch {
        if (current(page)) {
          void reply({ kind: "refused", browser, generation: page.generation }).catch(
            () => undefined,
          );
          page.forget();
        }
      }
    };
    const tell = (page: string, notice: LivePageNotice): void => {
      const state = held.get(page);
      if (!state || state.browser !== browser || !current(state)) return;
      const send = (): void => {
        void reply({ kind: "notice", browser, generation: page, notice }).catch(() => undefined);
      };
      if (state.offered) {
        send();
        if (notice.kind === "gone" || notice.kind === "closed") unhold(state);
      } else if (state.parent && notice.kind !== "gone" && notice.kind !== "closed") {
        // The guest may commit before its relay is ready; retain those navigation notices.
        void state.accepted.then((accepted) => {
          if (accepted && current(state)) send();
        });
      }
    };
    const sideEffect = (page: string, effect: LivePageSideEffect): void => {
      const state = held.get(page);
      if (state?.browser !== browser || !current(state)) return;
      void state.accepted.then((accepted) => {
        if (accepted && current(state))
          void reply({ kind: "side-effect", browser, generation: page, effect }).catch(
            () => undefined,
          );
      });
    };
    const reservePopup = (opener: string, url: string, viewport: LivePageViewport) => {
      if (
        opener !== generation ||
        !current(parent) ||
        [...held.values()].some((page) => page.parent === opener)
      ) {
        sideEffect(opener, { kind: "popup-refused", url });
        return;
      }
      const child = hold(browser, randomUUID(), connection, generation);
      // Chromium must keep its original opener and POST. We reserve its slot synchronously, but
      // no request in the guest can be released before TaskBrowsers accepts the reservation.
      child.accepted = reply({ kind: "popup", ...binding, child: child.generation, url })
        .catch(() => false)
        .then((accepted) => {
          if (!accepted) child.forget();
          return accepted;
        });
      return {
        page: child.generation,
        viewport,
        adopted: (endpoint: Promise<{ endpoint: string }>) => {
          void offer(child, endpoint);
        },
        failed: (error: unknown) => {
          void offer(child, Promise.reject(error));
        },
      };
    };
    void offer(
      parent,
      pages.open({
        browser: generation,
        page: generation,
        viewport: order.viewport,
        // Network requests wait for the background; synchronous navigation hooks refuse local schemes.
        allow: ({ url }) => url === "about:blank" && current(parent),
        background: {
          electronAgent: electronAgent(),
          proxy: order.proxy,
          authority: {
            generation,
            decide: async (from, request, signal, contents) => {
              if (from !== generation || signal.aborted || !current(parent)) return false;
              const page = contents ? held.get(pages.pageOf(contents) ?? "") : parent;
              if (
                !page ||
                page.browser !== browser ||
                !current(page) ||
                !(await page.accepted) ||
                !(await page.prepared) ||
                !current(page) ||
                signal.aborted
              )
                return false;
              const allowed = await reply({
                kind: "request",
                browser,
                generation: page.generation,
                request,
              });
              return allowed && current(page) && !signal.aborted;
            },
          },
          onRefused: sideEffect,
          onPopupRefused: (page, url) => sideEffect(page, { kind: "popup-refused", url }),
          owns: (contents) => {
            const page = held.get(pages.pageOf(contents) ?? "");
            return page?.browser === browser && current(page) && page.offered && page.ready;
          },
          onDownload: (contents, offer) => {
            const page = pages.pageOf(contents);
            if (page) sideEffect(page, { kind: "download-cancelled", ...offer });
          },
          notice: tell,
          reservePopup,
        },
      }),
    );
  };
}
