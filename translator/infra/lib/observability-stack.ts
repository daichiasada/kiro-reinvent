import {
  CfnOutput,
  Duration,
  Stack,
  Tags,
  type StackProps,
  aws_applicationsignals as applicationsignals,
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as cloudwatchActions,
  aws_sns as sns,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';

export interface ObservabilityStackProps extends StackProps {
  /** Current Lambda function name behind the picker Function URL. */
  readonly pickerFn: string;
  /** Current Lambda function name behind the translator ask Function URL. */
  readonly askFn: string;
  /** Current Lambda function name for the read-only share sync API. */
  readonly shareSyncFn: string;
  /** Current Lambda function name for the share API. */
  readonly shareFn: string;
  /**
   * ARN of the existing SNS topic (AiCostAlerts) created by ReInventCostAlerts
   * (Issue #43). Passed by context so account-specific identifiers stay out of
   * committed source. The topic is imported, never modified.
   */
  readonly alertTopicArn: string;
}

const SLO_PERIOD_SECONDS = 300;

/**
 * Standalone CloudWatch observability stack (Issue #44, CloudWatch Omni).
 *
 * Deliberately separate from ReInventTranslator / ReInventPicker / the
 * ReInventCostAlerts app so deploying observability cannot update the live
 * app stacks, and vice versa. The only shared resource is the existing SNS
 * topic imported by ARN; it is not modified.
 *
 * Adopted from CloudWatch Omni: SLOs (Application Signals SLOs) built on
 * ordinary CloudWatch metrics, so the browser/Lambda apps do NOT need
 * Application Signals or OpenTelemetry instrumentation. Rejected:
 * agent experiments and agent cost, which require OpenTelemetry agent spans;
 * these apps call Bedrock directly and would need a forced architecture
 * change to produce such spans.
 */
export class ObservabilityStack extends Stack {
  constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);

    Tags.of(this).add('app', 'reinvent-observability');

    const alertTopic = sns.Topic.fromTopicArn(this, 'AiCostAlerts', props.alertTopicArn);

    // ---------- Period-based availability SLOs (metric math) ----------
    // availability = 100 * (total - 5xx) / total per 5-minute period.
    // Idle periods (total = 0) count as good so low-traffic nights do not
    // burn error budget. Missing Url5xxCount series evaluates as 0 in the
    // expression (verified with get-metric-data before deploy).
    const createAvailabilitySlo = (
      id: string,
      name: string,
      functionName: string,
      description: string,
    ): applicationsignals.CfnServiceLevelObjective => {
      const urlMetric = (metricName: string) => ({
        metricStat: {
          metric: {
            namespace: 'AWS/Lambda',
            metricName,
            dimensions: [{ name: 'FunctionName', value: functionName }],
          },
          period: SLO_PERIOD_SECONDS,
          stat: 'Sum',
        },
        returnData: false,
      });

      return new applicationsignals.CfnServiceLevelObjective(this, id, {
        name,
        description,
        sli: {
          comparisonOperator: 'GreaterThanOrEqualTo',
          metricThreshold: 99,
          sliMetric: {
            // The API requires MetricDataQueries to be the only populated
            // SliMetric field; period/stat live in each MetricStat.
            metricDataQueries: [
              { id: 'total', ...urlMetric('UrlRequestCount') },
              { id: 'errors', ...urlMetric('Url5xxCount') },
              {
                id: 'availability',
                expression: 'IF(total > 0, 100*(total-errors)/total, 100)',
                returnData: true,
              },
            ],
          },
        },
        goal: {
          attainmentGoal: 99,
          interval: {
            rollingInterval: { duration: 7, durationUnit: 'DAY' },
          },
          warningThreshold: 50,
        },
        burnRateConfigurations: [
          { lookBackWindowMinutes: 60 },
          { lookBackWindowMinutes: 360 },
        ],
      });
    };

    const pickerSlo = createAvailabilitySlo(
      'PickerApiAvailability',
      'ReInventPicker-api-availability',
      props.pickerFn,
      're:Invent session picker Recommend Function URL availability (99% of 5-minute periods, rolling 7 days)',
    );
    const askSlo = createAvailabilitySlo(
      'AskAvailability',
      'ReInventTranslator-ask-availability',
      props.askFn,
      're:Translate ask Function URL availability (99% of 5-minute periods, rolling 7 days)',
    );

    // ---------- Lambda error alarms -> existing SNS topic ----------
    const errorAlarm = (id: string, alarmName: string, functionName: string, label: string) => {
      const alarm = new cloudwatch.Alarm(this, id, {
        alarmName,
        alarmDescription: `Lambda ${label} Errors > 0 in 5 minutes (Issue #44). Missing data is not breaching.`,
        metric: new cloudwatch.Metric({
          namespace: 'AWS/Lambda',
          metricName: 'Errors',
          dimensionsMap: { FunctionName: functionName },
          statistic: 'Sum',
          period: Duration.minutes(5),
        }),
        threshold: 0,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      alarm.addAlarmAction(new cloudwatchActions.SnsAction(alertTopic));
      return alarm;
    };

    errorAlarm('PickerRecommendErrors', 'ReInventPicker-Recommend-Errors', props.pickerFn, 'picker Recommend');
    errorAlarm('TranslatorAskErrors', 'ReInventTranslator-Ask-Errors', props.askFn, 'translator AskFn');
    errorAlarm('TranslatorShareSyncErrors', 'ReInventTranslator-ShareSync-Errors', props.shareSyncFn, 'translator ShareSyncFn');

    // ---------- CloudWatch dashboard ----------
    const region = Stack.of(this).region;
    const sloConsole = `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#application-signals:service-level-objectives`;

    const fnLabel = (fn: string, short: string) => ({ functionName: fn, label: short });
    const functions = [
      fnLabel(props.pickerFn, 'picker-recommend'),
      fnLabel(props.askFn, 'translator-ask'),
      fnLabel(props.shareSyncFn, 'translator-share-sync'),
      fnLabel(props.shareFn, 'translator-share'),
    ];

    const bedrockSearch = (metricName: string) =>
      new cloudwatch.MathExpression({
        expression: `SEARCH('{AWS/Bedrock,ModelId} MetricName="${metricName}"', 'Sum', 300)`,
      });

    const dashboard = new cloudwatch.Dashboard(this, 'ReInventAppsDashboard', {
      dashboardName: 'ReInvent-Apps',
    });

    dashboard.addWidgets(
      new cloudwatch.TextWidget({
        width: 24,
        height: 4,
        markdown: [
          '# re:Translate + re:Invent セッションピッカー (Issue #44)',
          '',
          'CloudWatch Omni のうち **SLO だけ**を採用しています。SLO は Lambda Function URL の CloudWatch メトリクスの metric math で計算するため、Application Signals / OpenTelemetry の計装は不要です。',
          '',
          `- [Application Signals SLO コンソール](${sloConsole}) — \`ReInventPicker-api-availability\` / \`ReInventTranslator-ask-availability\` (99%、ローリング 7 日、バーンレート 60 / 360 分)`,
          '- 不採用: agent experiments / agent cost。OpenTelemetry のエージェントスパンが前提で、この 2 アプリは Bedrock を直接呼ぶため、計装は不自然なアーキテクチャ変更になります。',
          '- アラーム: Recommend / AskFn / ShareSyncFn の `Errors > 0` (5 分、欠損は非違反) → 既存の SNS トピック `AiCostAlerts`。',
          '- 注: Application Signals の SLO / エラーバジェットを表す安定した CloudWatch メトリクスが無いため、SLO ウィジェットは載せていません。',
        ].join('\n'),
      }),
    );

    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Bedrock tokens by model (Input/OutputTokenCount)',
        width: 12,
        left: [bedrockSearch('InputTokenCount'), bedrockSearch('OutputTokenCount')],
        leftYAxis: { min: 0 },
      }),
      new cloudwatch.GraphWidget({
        title: 'Bedrock Invocations by model',
        width: 12,
        left: [bedrockSearch('Invocations')],
        leftYAxis: { min: 0 },
      }),
    );

    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Lambda Duration p95 (Function URL functions)',
        width: 12,
        left: functions.map(
          ({ functionName, label }) =>
            new cloudwatch.Metric({
              namespace: 'AWS/Lambda',
              metricName: 'Duration',
              dimensionsMap: { FunctionName: functionName },
              statistic: 'p95',
              period: Duration.minutes(5),
              label,
            }),
        ),
        leftYAxis: { min: 0 },
      }),
      new cloudwatch.GraphWidget({
        title: 'Lambda Errors (4 functions)',
        width: 12,
        left: functions.map(
          ({ functionName, label }) =>
            new cloudwatch.Metric({
              namespace: 'AWS/Lambda',
              metricName: 'Errors',
              dimensionsMap: { FunctionName: functionName },
              statistic: 'Sum',
              period: Duration.minutes(5),
              label,
            }),
        ),
        leftYAxis: { min: 0 },
      }),
    );

    new CfnOutput(this, 'PickerSloName', { value: pickerSlo.name });
    new CfnOutput(this, 'AskSloName', { value: askSlo.name });
    new CfnOutput(this, 'DashboardName', { value: dashboard.dashboardName });
  }
}