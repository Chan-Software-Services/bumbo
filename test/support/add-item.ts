// A process that adds one item: `add-item.ts <home> <time> <text>`.
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";

const [, , home = "", time = "", text = ""] = process.argv;

openTodo(
  openHome(home, () => {}),
  () => new Date(time),
).add([text]);
