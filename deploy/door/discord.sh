# shellcheck shell=bash
# shellcheck disable=SC2034 # The install and the removal use what this sets.
#
# What the install and its removal ask and say of Discord. `deploy/install.sh` and
# `deploy/uninstall.sh` source the file of `deploy/door/` that `deploy/door/chosen` names, and each
# such file defines the same constants: those below, and no others.
#
# To source it only defines things, since the install does so before it has checked anything. A form
# is a regular expression that the whole of an answer matches, as bash's `=~` reads it, and the
# question is asked again until one does.

# The secret that the door reads its token from, as `secrets.env` names it.
TOKEN_NAME='DISCORD_TOKEN'

# The question for the bot token, whose answer is not shown, and the form of one.
TOKEN_PROMPT='Bot token (press Reset Token in the Discord developer portal first and paste the new one here only):'
TOKEN_FORM='^[A-Za-z0-9._-]+$'

# The question for the id of the only user whom Bumbo obeys, and the form of an id.
USER_ID_PROMPT="Daniel's Discord user id (digits only):"
USER_ID_FORM='^[0-9]+$'

# What `--ci` answers in Daniel's place. Neither is anyone's: Discord takes no such token.
CI_TOKEN='ci-fake-token'
CI_USER_ID='100000000000000000'

# What Bumbo says, in its log, when its bot has not been invited yet, and what the install says
# above the link that invites it.
NO_SERVER='The bot is in no server'
INVITE_WORDS='The bot is in no server yet. Invite it to yours with this link; Bumbo tries again every 30 seconds:'

# What the removal leaves of the door, for Daniel to delete by hand.
DOOR_LEFT='the bot in the Discord developer portal, and its token with it'
