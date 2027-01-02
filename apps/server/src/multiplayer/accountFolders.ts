/** The folders T3 Code keeps people's sign-ins in, as this process named them. */
const folders = new Set<string>();

export const rememberAccountFolder = (folder: string) => {
  folders.add(folder);
};

/**
 * Such a folder has a person's ID in its name and is nothing to type: terminals here point there
 * already. So messages that tell where to sign in leave it out.
 */
export const isAccountFolder = (folder: string) => folders.has(folder);
