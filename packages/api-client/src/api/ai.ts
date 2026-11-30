// AI 助手的确认卡片（docs/design/P3-07 4.4 节）。
import { post } from "../http";
import type { AiAction } from "../types";

/** 确认卡片上的操作，由 AI 助手以自己的身份执行。重复确认返回当前状态；已过期、已取消或已处理时为 409（data.action 是当前状态）。 */
export const confirmAiAction = (id: string) => post<AiAction>("/v1/ai/actions/" + encodeURIComponent(id) + "/confirm");

/** 取消卡片上的操作。重复取消返回当前状态；已确认的不能取消（409）。 */
export const cancelAiAction = (id: string) => post<AiAction>("/v1/ai/actions/" + encodeURIComponent(id) + "/cancel");
