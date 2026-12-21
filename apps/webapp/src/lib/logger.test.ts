import { ReplyError } from "ioredis";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { logger } from "./logger";

type Serializer = (value: unknown) => unknown;

function serializeError(value: unknown, key = "error"): unknown {
	const serializers = (logger as unknown as Record<symbol, Record<string, Serializer>>)[
		pino.symbols.serializersSym
	];
	return serializers[key]?.(value);
}

describe("logger", () => {
	it("logs an Error under `error` with its type, message and stack, not as {}", () => {
		const serialized = serializeError(new TypeError("deletePrivateObject is not defined"));

		expect(serialized).toMatchObject({
			type: "TypeError",
			message: "deletePrivateObject is not defined",
			stack: expect.stringContaining("deletePrivateObject is not defined"),
		});
	});

	it("leaves a non-Error `error` value as it is", () => {
		expect(serializeError("NoSuchKey")).toBe("NoSuchKey");
		expect(serializeError({ code: "E1" })).toEqual({ code: "E1" });
	});

	describe("with a failed Redis command", () => {
		const CLIENT_IP = "203.0.113.42";

		/** A rejected command as ioredis reports it: with its name and every argument. */
		function redisFailure(name = "evalsha"): Error {
			return Object.assign(new ReplyError("ERR script failed"), {
				command: { name, args: ["sha", "1", `ratelimit:auth:${CLIENT_IP}:1`] },
			});
		}

		it("keeps the error and the command name, but not the arguments", () => {
			const error = redisFailure();
			const serialized = serializeError(error);

			expect(serialized).toMatchObject({
				type: "ReplyError",
				message: "ERR script failed",
				stack: expect.stringContaining("ERR script failed"),
			});
			expect((serialized as { command: unknown }).command).toEqual({ name: "evalsha" });
			expect(JSON.stringify(serialized)).not.toContain(CLIENT_IP);
			// The caller still owns the error, so logging must not change it.
			expect(error).toMatchObject({ command: { args: expect.any(Array) } });
		});

		it("covers the `err` key as well", () => {
			expect(serializeError(redisFailure(), "err")).toMatchObject({ type: "ReplyError" });
			expect(JSON.stringify(serializeError(redisFailure(), "err"))).not.toContain(CLIENT_IP);
		});

		it("names the command when the Redis error is a cause", () => {
			const serialized = serializeError(
				new Error("Limit check failed", {
					cause: new Error("Storage failed", { cause: redisFailure() }),
				}),
			);

			expect(serialized).toMatchObject({
				type: "Error",
				message: "Limit check failed: Storage failed: ERR script failed",
				stack: expect.stringContaining("caused by: ReplyError: ERR script failed"),
				command: { name: "evalsha" },
			});
			expect(JSON.stringify(serialized)).not.toContain(CLIENT_IP);
		});

		it("survives a circular cause", () => {
			const error = new Error("outer");
			error.cause = new Error("inner", { cause: error });

			expect(serializeError(error)).toMatchObject({ type: "Error" });
		});

		it.each([
			["an aggregate error", () => new AggregateError([redisFailure("get")], "All failed")],
			[
				"another error's property",
				() => Object.assign(new Error("All nodes failed"), { lastNodeError: redisFailure("get") }),
			],
			[
				"an aborted transaction",
				() => Object.assign(new Error("EXECABORT"), { previousErrors: [redisFailure("get")] }),
			],
		])("drops the arguments inside %s", (_where, build) => {
			const line = JSON.stringify(serializeError(build()));

			expect(line).toContain('"command":{"name":"get"}');
			expect(line).not.toContain(CLIENT_IP);
		});
	});

	it("leaves the properties of other errors as they are", () => {
		const fields = {
			code: "E1",
			command: "git status",
			args: ["a"],
			errors: [{ path: "name" }],
		};

		expect(serializeError(Object.assign(new Error("failed"), fields))).toMatchObject(fields);
	});
});
