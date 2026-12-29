// The door's messages, components, forms and commands as Discord's API takes them.
import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  ButtonStyle,
  ComponentType,
  MessageFlags,
  messageLink,
  TextInputStyle,
} from "discord.js";
import type { Button, CommandSpec, Component, Message, Modal } from "../port.ts";

const BUTTON_STYLES = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
} as const;

/** Discord shows at most this many buttons in one row. */
const ROW_OF_BUTTONS = 5;

/** Nobody is pinged but whom a message allows. */
export const pings = (users: string[] = []) => ({ parse: [], users });

const button = (component: Button) => ({
  type: ComponentType.Button,
  custom_id: component.customId,
  label: component.label,
  style: BUTTON_STYLES[component.style],
});

// A select takes a row to itself; buttons that follow one another share a row.
function rows(components: Component[]) {
  const made: { type: ComponentType.ActionRow; components: object[] }[] = [];
  let buttons: object[] | undefined;
  for (const component of components) {
    if (component.kind === "select") {
      buttons = undefined;
      made.push({
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.StringSelect,
            custom_id: component.customId,
            placeholder: component.placeholder,
            min_values: 1,
            max_values: component.multiple ? component.options.length : 1,
            options: component.options.map(({ value, label }) => ({ value, label })),
          },
        ],
      });
    } else {
      if (!buttons || buttons.length === ROW_OF_BUTTONS) {
        buttons = [];
        made.push({ type: ComponentType.ActionRow, components: buttons });
      }
      buttons.push(button(component));
    }
  }
  return made;
}

/**
 * A message to post, or what an edit makes of one: its components are always sent, so an edit
 * without any takes them away. `guildId` is the server that a link in the message leads to a
 * message of.
 */
export const messageBody = (message: Message, guildId: string) => ({
  content: message.link
    ? `${message.text} ${messageLink(message.link.channelId, message.link.messageId, guildId)}`
    : message.text,
  components: rows(message.components ?? []),
  flags: message.suppressEmbeds ? MessageFlags.SuppressEmbeds : 0,
  allowed_mentions: pings(message.allowedMentions?.users),
});

export const modalBody = (modal: Modal) => ({
  custom_id: modal.customId,
  title: modal.title,
  components: modal.fields.map((field) => ({
    type: ComponentType.ActionRow,
    components: [
      {
        type: ComponentType.TextInput,
        custom_id: field.id,
        label: field.label,
        style: field.style === "short" ? TextInputStyle.Short : TextInputStyle.Paragraph,
        required: field.required,
        max_length: field.maxLength,
      },
    ],
  })),
});

export const commandBody = (command: CommandSpec) => ({
  type: ApplicationCommandType.ChatInput,
  name: command.name,
  description: command.description,
  options: command.subcommands.map((subcommand) => ({
    type: ApplicationCommandOptionType.Subcommand,
    name: subcommand.name,
    description: subcommand.description,
    options: subcommand.options.map((option) => ({
      type:
        option.type === "integer"
          ? ApplicationCommandOptionType.Integer
          : ApplicationCommandOptionType.String,
      name: option.name,
      description: option.description,
      required: option.required,
      ...(option.choices && {
        choices: option.choices.map((choice) => ({ name: choice, value: choice })),
      }),
    })),
  })),
});
