import { listChats } from "@/lib/coach-store";
import { reply, signedIn } from "../../../../lib/coach-history-api";

export function GET() {
  return signedIn(async (email) => reply({ chats: await listChats(email) }));
}
