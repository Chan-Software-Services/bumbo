// The MCP SDK's types name this global of the DOM, which Node's types do not declare.
type HeadersInit = NonNullable<ConstructorParameters<typeof Headers>[0]>;
