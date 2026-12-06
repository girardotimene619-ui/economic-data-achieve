import { compare, type Data, type Value } from './dataset'
import type { Model } from './models'

export type Stored = Record<string, Value>

export function modelLikelihood(model: Model) {
  if (model.ll !== undefined) return model.ll
  if (model.method !== 'regress' || !model.unitWeights) return undefined
  const variance = model.errors.reduce((sum, e) => sum + e * e, 0) / model.n
  return -.5 * model.n * (Math.log(2 * Math.PI) + 1 + Math.log(variance))
}

export function estimationResults(model?: Model): Stored {
  if (!model) return {}
  const { method, outcome, n, df, modelDf, rmse, r2, adjR2, statistic, p, robust, panel, ll0, clusters } = model
  const linear = df !== undefined
  const ll = modelLikelihood(model)
  const scalar = (value?: number) => value ?? null
  return {
    cmd: method, depvar: outcome, N: n, df_m: modelDf,
    ...(linear ? { df_r: df, F: statistic } : { chi2: statistic }),
    ...(['regress', 'areg', 'ivregress', 'anova', 'newey'].includes(method) ? { r2: scalar(r2) } : {}),
    ...(['regress', 'areg', 'anova', 'newey', 'ivregress'].includes(method) ? { r2_a: scalar(adjR2) } : {}),
    ...(rmse === undefined ? {} : { rmse }),
    ...(ll === undefined ? {} : { ll }),
    ...(ll0 === undefined ? {} : { ll_0: ll0, r2_p: scalar(r2) }),
    ...(panel && method === 'xtreg' ? { N_g: panel.groups, sigma_u: panel.sigmaU, sigma_e: panel.sigmaE,
      rho: panel.rho, r2_w: scalar(panel.within), r2_b: scalar(panel.between), r2_o: scalar(panel.overall) } : {}),
    ...(model.responseModel ? { df_r: model.responseModel.dfResidual, deviance: model.responseModel.deviance,
      dispersion: model.responseModel.scale, phi: model.responseModel.scale, pearson: model.responseModel.pearson } : {}),
    ...(p === null ? {} : { p }),
    ...(clusters === undefined ? {} : { N_clust: clusters }),
    ...(model.clusterVariable === undefined ? {} : { clustvar: model.clusterVariable, vcetype: 'Robust' }),
    vce: model.vce ?? (clusters === undefined ? (robust ? 'robust' : ['regress', 'anova'].includes(method) ? 'ols' : method === 'ivregress' ? 'unadjusted' : 'oim') : 'cluster'),
  }
}

/** Model callbacks use the estimation snapshot. They remain safe when only
 * metadata or other variables changed and the required rows are still aligned.
 */
export function modelRowMapping(data: Data, model: Model, allowReorder = false) {
  const original = model.data
  if (data.observationOrder !== original.observationOrder || data.rows.length !== original.rows.length ||
      JSON.stringify(data.time) !== JSON.stringify(original.time)) return undefined
  const indices = new Map(original.rows.map((_, index) => [original.observationIds?.[index] ?? index, index]))
  const rows = data.rows.map((_, index) => indices.get(data.observationIds?.[index] ?? index) ?? -1)
  if (rows.includes(-1)) return undefined
  if (!allowReorder && rows.some((before, after) => before !== after)) return undefined
  if (data === original) return rows
  const names = model.dependencies ?? original.variables.map(variable => variable.name)
  const valid = names.every(name => {
    const before = original.variables.findIndex(variable => variable.name === name)
    const after = data.variables.findIndex(variable => variable.name === name)
    return before !== -1 && after !== -1 && original.variables[before].type === data.variables[after].type &&
      rows.every((oldIndex, newIndex) => compare(original.rows[oldIndex][before], data.rows[newIndex][after]) === 0)
  })
  return valid ? rows : undefined
}

export const sameEstimationData = (data: Data, model: Model) => modelRowMapping(data, model) !== undefined
