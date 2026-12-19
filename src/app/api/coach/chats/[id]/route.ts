import { appendExchange, deleteChat, readChat } from "@/lib/coach-store";
import {
  appendBody,
  deleteBody,
  readBody,
  reply,
  withChat,
  writeResult,
  type ChatRoute,
} from "../../../../../lib/coach-history-api";

export function GET(_request: Request, route: ChatRoute) {
  return withChat(route, async (email, id) => {
    const chat = await readChat(email, id);
    return chat ? reply({ chat }) : writeResult("missing");
  });
}

export function PUT(request: Request, route: ChatRoute) {
  return withChat(route, async (email, id) => {
    const body = await readBody(request, appendBody);
    if (body instanceof Response) return body;
    return writeResult(await appendExchange(email, id, body.previousTurnId, body.turn));
  });
}

export function DELETE(request: Request, route: ChatRoute) {
  return withChat(route, async (email, id) => {
    const body = await readBody(request, deleteBody);
    if (body instanceof Response) return body;
    return writeResult(await deleteChat(email, id, body.lastTurnId));
  });
}
