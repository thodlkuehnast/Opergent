declare module '*.css'
declare module '*.svg' {
  const url: string
  export default url
}
declare module '*?url' {
  const url: string
  export default url
}
declare module '*?url&no-inline' {
  const url: string
  export default url
}
