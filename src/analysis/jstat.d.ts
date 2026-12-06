declare module 'jstat' {
  export const jStat: {
    gammaln(x: number): number
    normal: { cdf(x: number, mean: number, sd: number): number; inv(p: number, mean: number, sd: number): number }
  }
}
