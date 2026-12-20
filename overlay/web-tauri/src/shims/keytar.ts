export async function getPassword (): Promise<string | null> { return null }
export async function setPassword (): Promise<boolean> { return false }
export async function deletePassword (): Promise<boolean> { return false }
export async function findCredentials (): Promise<any[]> { return [] }
export async function findPassword (): Promise<string | null> { return null }
export default { getPassword, setPassword, deletePassword, findCredentials, findPassword }
