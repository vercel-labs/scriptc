// A readable operator reads its options with ordinary property Gets, the way Node's operators read them: an own accessor runs its getter with the options value as receiver, a member the prototype chain defines answers instead of reading undefined, and a getter that throws throws where Node throws. Node reads concurrency and highWaterMark twice, the presence test and then the value, so those getters run both times and the second answer is the one the operator uses. An inherited signal takes part in validation and aborts the operator it was passed to.
import { Readable } from "node:stream";

function tick(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function outcome(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    (value) => `ok ${String(value)}`,
    (error: Error) => `err ${error.name} ${error.message}`,
  );
}

async function main(): Promise<void> {
  // An own concurrency getter answers the value the operator uses: a valid one runs the map, an out-of-range one is Node's range error.
  {
    const valid = {
      get concurrency(): number {
        return 2;
      },
    };
    const values = await Readable.from(["a", "b", "c"])
      .map(async (value: string) => {
        await tick(1);
        return value.toUpperCase();
      }, valid)
      .toArray();
    console.log("own concurrency getter", values.join(","));
    const zero = {
      get concurrency(): number {
        return 0;
      },
    };
    try {
      Readable.from(["a"]).map((value: string) => value, zero);
      console.log("zero concurrency getter no throw");
    } catch (error) {
      const err = error as Error & { code?: string };
      console.log("zero concurrency getter", err.code, err.message);
    }
  }

  // An own highWaterMark getter answers too, including a value the range check rejects.
  {
    const negative = {
      get highWaterMark(): number {
        return -1;
      },
    };
    try {
      Readable.from(["a"]).map((value: string) => value, negative);
      console.log("negative highWaterMark getter no throw");
    } catch (error) {
      const err = error as Error & { code?: string };
      console.log("negative highWaterMark getter", err.code, err.message);
    }
  }

  // concurrency and highWaterMark inherited from the options value's prototype answer as own ones do.
  {
    const options = Object.create({ concurrency: 2, highWaterMark: 3 });
    const values = await Readable.from(["a", "b", "c", "d"])
      .map(async (value: string) => {
        await tick(1);
        return value;
      }, options)
      .toArray();
    console.log("inherited options", values.join(","), Object.keys(options).length);
    const zero = Object.create({ concurrency: 0 });
    try {
      Readable.from(["a"]).map((value: string) => value, zero);
      console.log("inherited zero concurrency no throw");
    } catch (error) {
      const err = error as Error & { code?: string };
      console.log("inherited zero concurrency", err.code, err.message);
    }
    const negative = Object.create({ highWaterMark: -1 });
    try {
      Readable.from(["a"]).map((value: string) => value, negative);
      console.log("inherited negative highWaterMark no throw");
    } catch (error) {
      const err = error as Error & { code?: string };
      console.log("inherited negative highWaterMark", err.code, err.message);
    }
  }

  // A throwing concurrency getter throws out of the operator call, exactly as Node's read of it does.
  {
    const options = {
      get concurrency(): number {
        throw new Error("concurrency boom");
      },
    };
    try {
      Readable.from(["a"]).map((value: string) => value, options);
      console.log("throwing concurrency getter no throw");
    } catch (error) {
      console.log("throwing concurrency getter", (error as Error).message);
    }
  }

  // A throwing highWaterMark getter throws the same way.
  {
    const options = {
      get highWaterMark(): number {
        throw new Error("highWaterMark boom");
      },
    };
    try {
      Readable.from(["a"]).map((value: string) => value, options);
      console.log("throwing highWaterMark getter no throw");
    } catch (error) {
      console.log("throwing highWaterMark getter", (error as Error).message);
    }
  }

  // Node reads concurrency and highWaterMark twice: the `!= null` presence test, then the value the operator uses. The getter runs both times.
  {
    let reads = 0;
    const options = {
      get concurrency(): number {
        reads += 1;
        return 1;
      },
    };
    const values = await Readable.from(["a", "b"]).map((value: string) => value, options).toArray();
    console.log("concurrency read count", reads, values.join(","));
  }

  // The second answer is the one the operator uses, so one the range check rejects rejects the call.
  {
    let reads = 0;
    const options = {
      get concurrency(): number {
        reads += 1;
        return reads === 1 ? 1 : 0;
      },
    };
    try {
      Readable.from(["a"]).map((value: string) => value, options);
      console.log("second concurrency answer no throw", reads);
    } catch (error) {
      const err = error as Error & { code?: string };
      console.log("second concurrency answer", err.code, err.message, reads);
    }
    let hwmReads = 0;
    const hwmOptions = {
      get highWaterMark(): number {
        hwmReads += 1;
        return hwmReads === 1 ? 1 : -1;
      },
    };
    try {
      Readable.from(["a"]).map((value: string) => value, hwmOptions);
      console.log("second highWaterMark answer no throw", hwmReads);
    } catch (error) {
      const err = error as Error & { code?: string };
      console.log("second highWaterMark answer", err.code, err.message, hwmReads);
    }
  }

  // A getter that throws on its second read throws out of the operator call, and one whose first read answers null or undefined is never read again.
  {
    let reads = 0;
    const options = {
      get highWaterMark(): number {
        reads += 1;
        if (reads === 2) {
          throw new Error("highWaterMark second read");
        }
        return 1;
      },
    };
    try {
      Readable.from(["a"]).map((value: string) => value, options);
      console.log("second read throw no throw", reads);
    } catch (error) {
      console.log("second read throw", (error as Error).message, reads);
    }
    let absentReads = 0;
    const absent = {
      get concurrency(): number | undefined {
        absentReads += 1;
        if (absentReads === 1) {
          return undefined;
        }
        throw new Error("absent concurrency second read");
      },
    };
    const values = await Readable.from(["a", "b"]).map((value: string) => value, absent).toArray();
    console.log("absent first read", absentReads, values.join(","));
  }

  // take and drop read only signal, so a highWaterMark getter that throws never runs for them, as in Node's take().
  {
    const options = {
      get highWaterMark(): number {
        throw new Error("take highWaterMark boom");
      },
    } as unknown as { signal?: AbortSignal };
    try {
      Readable.from(["a"]).take(1, options);
      console.log("take throwing getter no throw");
    } catch (error) {
      console.log("take throwing getter", (error as Error).message);
    }
  }

  // validateAbortSignal accepts an object that has an `aborted` member; one
  // that lacks it is Node's type error, thrown before the operator starts.
  {
    const options = { signal: {} } as unknown as { signal?: AbortSignal };
    try {
      Readable.from(["a"]).map((value: string) => value, options);
      console.log("signal without aborted no throw");
    } catch (error) {
      const err = error as Error & { code?: string };
      console.log("signal without aborted", err.code, err.message);
    }
    try {
      Readable.from(["a"]).take(1, options);
      console.log("take signal without aborted no throw");
    } catch (error) {
      const err = error as Error & { code?: string };
      console.log("take signal without aborted", err.code, err.message);
    }
  }

  // An inherited signal that is not aborted lets the operator run.
  {
    const controller = new AbortController();
    const options = Object.create({ signal: controller.signal });
    const values = await Readable.from(["a", "b"]).map((value: string) => value + "!", options).toArray();
    console.log("inherited signal", values.join(","));
  }

  // An inherited signal that is already aborted rejects before any callback runs.
  {
    const controller = new AbortController();
    controller.abort(new Error("already gone"));
    const options = Object.create({ signal: controller.signal, concurrency: 2 });
    let calls = 0;
    const mapped = Readable.from(["a", "b"])
      .map((value: string) => {
        calls += 1;
        return value;
      }, options)
      .toArray();
    console.log("inherited aborted signal", await outcome(mapped), "calls", calls);
    console.log("inherited aborted take", await outcome(Readable.from(["a", "b"]).take(1, options).toArray()));
    console.log("inherited aborted drop", await outcome(Readable.from(["a", "b"]).drop(1, options).toArray()));
  }

  // An inherited signal aborted while the operator runs rejects it.
  {
    const controller = new AbortController();
    const options = Object.create({ signal: controller.signal });
    const running = Readable.from(["a", "b", "c"])
      .map(async (value: string) => {
        await tick(5);
        return value;
      }, options)
      .toArray();
    await tick(1);
    controller.abort(new Error("stop now"));
    console.log("inherited signal abort during", await outcome(running));
  }

  // toArray and reduce read an inherited signal too, and reject on an aborted one.
  {
    const controller = new AbortController();
    const options = Object.create({ signal: controller.signal });
    const values = await Readable.from(["a", "b"]).toArray(options);
    const joined = await Readable.from(["a", "b"]).reduce(
      (total: string, value: string) => total + value,
      "",
      options,
    );
    console.log("inherited signal toArray reduce", values.join(","), joined);
  }
  {
    const controller = new AbortController();
    controller.abort();
    const options = Object.create({ signal: controller.signal });
    console.log("inherited aborted toArray", await outcome(Readable.from(["a", "b"]).toArray(options)));
    const reduced = Readable.from(["a", "b"]).reduce(
      (total: string, value: string) => total + value,
      "",
      options,
    );
    console.log("inherited aborted reduce", await outcome(reduced));
  }
}

void main();
