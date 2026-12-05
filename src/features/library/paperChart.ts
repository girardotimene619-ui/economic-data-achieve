import type { EChartsCoreOption } from 'echarts/core'
import type { ChartConfig } from '../../services/metadata'
import type { ChartData } from '../../services/tabular/chart'

const ink = '#222222'
const fontFamily = '"Times New Roman", SimSun, "Songti SC", "Noto Serif CJK SC", serif'

export function paperChartOptions(type: ChartConfig['type'], data: ChartData): EChartsCoreOption {
  const scatter = type === 'scatter'
  const continuous = scatter && data.numericX
  const axis = {
    nameLocation: 'middle',
    nameTextStyle: { color: ink, fontFamily, fontSize: 12, width: 170, overflow: 'truncate' },
    axisLine: { show: true, onZero: false, lineStyle: { color: ink, width: 1 } },
    axisTick: { show: true, length: 4, lineStyle: { color: ink } },
    axisLabel: { color: ink, hideOverlap: true, fontSize: 11, fontFamily },
  }
  const seriesStyle = type === 'line' ? {
    symbol: 'emptyCircle', symbolSize: 5, connectNulls: false, lineStyle: { color: ink, width: 1.5 },
  } : type === 'bar' ? {
    barMaxWidth: 34, itemStyle: { color: '#747474', borderColor: ink, borderWidth: 0.6 },
  } : { symbol: 'circle', symbolSize: 5 }

  return {
    backgroundColor: '#ffffff',
    animation: false,
    textStyle: { color: ink, fontFamily },
    grid: { top: 18, bottom: 67, left: 58, right: 18, containLabel: true },
    title: {
      text: data.yLabel, left: 'center', bottom: 5,
      textStyle: { color: ink, fontFamily, fontSize: 13, fontWeight: 'normal', width: 290, overflow: 'truncate' },
    },
    tooltip: { trigger: scatter ? 'item' : 'axis', confine: true, renderMode: 'richText' },
    xAxis: {
      ...axis, type: continuous ? 'value' : 'category', data: continuous ? undefined : data.categories,
      boundaryGap: type === 'bar', name: data.xLabel, nameGap: 26,
      splitLine: { show: false },
    },
    yAxis: {
      ...axis, type: 'value', name: data.yLabel, nameRotate: 90, nameGap: 55,
      splitLine: { show: true, lineStyle: { color: '#d2d2d2', type: 'dashed', width: 0.7 } },
    },
    series: [{ name: data.yLabel, type, data: scatter ? data.points : data.values, itemStyle: { color: ink }, ...seriesStyle }],
  }
}
