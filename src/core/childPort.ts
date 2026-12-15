/**
 * The port a process the core starts (`HostChildSpawner`) answers through:
 * Electron's `utilityProcess` gives it `process.parentPort`, and a test's or
 * a headless core's Node `fork` gives it `process.send`, so one entry runs
 * under both.
 */
export type ChildPort<Order, Answer> = {
  send: (message: Answer) => void;
  listen: (listener: (message: Order) => void) => void;
};

export function childPort<Order, Answer>(): ChildPort<Order, Answer> {
  const electronPort = (
    process as unknown as {
      parentPort?: {
        postMessage: (message: unknown) => void;
        on: (event: "message", listener: (event: { data: unknown }) => void) => void;
      };
    }
  ).parentPort;
  if (electronPort) {
    return {
      send: (message) => electronPort.postMessage(message),
      listen: (listener) => electronPort.on("message", (event) => listener(event.data as Order)),
    };
  }
  if (process.send) {
    const send = process.send.bind(process);
    return {
      send: (message) => {
        send(message);
      },
      listen: (listener) => process.on("message", (message) => listener(message as Order)),
    };
  }
  throw new Error("this process was started with no parent to answer");
}
