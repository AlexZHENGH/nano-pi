import type { TelemetryStore } from "nano-pi-telemetry";
import { ChordError } from "./errors.ts";
import { openNodeSqliteDatabase } from "./sqlite-node.ts";
import { querySqliteMetrics, querySqliteTrace, querySqliteTraces } from "./telemetry-sqlite.ts";

/** 以 SQLite 只读模式打开的遥测查询存储句柄。 */
export type SqliteTelemetryStore = TelemetryStore & {
	/** 关闭底层只读 SQLite 文件连接；关闭后继续查询应抛出错误。 */
	close(): Promise<void>;
};

/**
 * 以 SQLite 只读模式打开 `path` 对应的遥测数据库文件。
 *
 * 行为要求：
 * 1. 调用 `openNodeSqliteDatabase(path, { readOnly: true })` 打开只读连接；
 * 2. 查询 `sqlite_master` 确认 `telemetry_spans` 与 `telemetry_metrics` 两张表均存在，
 *    若缺失则关闭连接并抛出 `ChordError("not_found", ...)`；
 * 3. 返回实现 `findTraces`、`getTrace`、`findMetrics` 与 `close()` 的只读句柄；
 *    `close()` 调用后再执行任何查询均抛出 `ChordError("closed", ...)`。
 */
export async function openTelemetryStore(path: string): Promise<SqliteTelemetryStore> {
	const db = await openNodeSqliteDatabase(path, { readOnly: true });
	const tables = db
		.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('telemetry_spans', 'telemetry_metrics')",
		)
		.all();
	if (tables.length < 2) {
		db.close();
		throw new ChordError("not_found", `文件不包含完整的遥测表结构：${path}`);
	}

	let closed = false;
	const assertOpen = (): void => {
		if (closed) {
			throw new ChordError("closed", "只读遥测存储已关闭，无法继续查询");
		}
	};

	return {
		async findTraces(query) {
			assertOpen();
			return querySqliteTraces(db, query);
		},
		async getTrace(traceId) {
			assertOpen();
			return querySqliteTrace(db, traceId);
		},
		async findMetrics(query) {
			assertOpen();
			return querySqliteMetrics(db, query);
		},
		async close() {
			if (closed) return;
			closed = true;
			db.close();
		},
	};
}
