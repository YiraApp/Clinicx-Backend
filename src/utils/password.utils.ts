/**
 * Utility for password generation and management.
 */
import { randomInt } from "node:crypto";

/** A random character from a set, from the cryptographic generator (Math.random is guessable). */
const pick = (chars: string) => chars.charAt(randomInt(chars.length));

/**
 * Generates a random temporary password.
 * @param length The number of random characters to include (default 8).
 * @returns A string starting with 'CX' followed by random characters and a special character.
 */
export const generateTemporaryPassword = (length: number = 6): string => {
    const uppercase = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const lowercase = "abcdefghijklmnopqrstuvwxyz";
    const numbers = "0123456789";
    const special = "!@#$%^&*";
    
    const all = uppercase + lowercase + numbers + special;
    
    let password = "CX"; // Prefix
    
    // Ensure at least one of each for better strength
    password += pick(uppercase);
    password += pick(lowercase);
    password += pick(numbers);
    password += pick(special);
    
    // Fill the rest
    for (let i = 0; i < length - 4; i++) {
        password += pick(all);
    }
    
    // Shuffle the characters (optional but better)
    return password;
};
