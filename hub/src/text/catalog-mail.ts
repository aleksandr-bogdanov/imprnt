import { board } from "./entry.ts";

// The catalog's lines of page 224, a person's mail: part of the one text catalog, which spreads them into its own (X18).

export const MAIL_LINES = {
  // A mailbox's password in the list of secrets (ML03).
  secretMailbox: board("the mailbox password"),
  secretMailboxName: board("Mailbox password"),
  secretMailboxOf: board("Password of {mailbox}"),
  partMail: board("mail"),
  // Why a mailbox was not connected (ML02).
  mailBadHost: board("Type the mail server as a name such as imap.example.com, with its port"),
  mailBadSignIn: board("Type the name you sign in with"),
  mailBadAddress: board("Type at least 1 mail address, such as me@example.com"),
  mailBadPassword: board("Paste the app password as the host shows it"),
  mailAlready: board("{mailbox} is connected already"),
  mailRefused: board("{host} refused the sign-in. Check the sign-in name, and use an app password, not the password of the account"),
  mailNotReached: board("{host} was not reached: {reason}"),
  mailCannotMove: board("{host} cannot move a mail safely, so the Hub does not use it"),
  mailNoPassword: board("its password is not set"),
};
