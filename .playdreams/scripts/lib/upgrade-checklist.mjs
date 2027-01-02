// What only a person can check after a Godot upgrade. $upgrade-engine prints it when its checks passed.
export const PLAYER_CHECKLIST = `Before players get it, check by hand:
  - Saves: install the new build over the old one and open a real save.
  - Purchases, if the game has them: buy something, restore purchases, and use something bought in the old version.
  - A way back: keep the old build and a branch with the old Godot version. Stores do not accept a lower version
    number, so going back means a new release. Check that the old version can open a save the new one wrote.
  - Play the game yourself on a real phone.`;
