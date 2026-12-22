/** A change the to-do refuses. Its message is what Daniel is told. */
export class Refusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Refusal";
  }
}
