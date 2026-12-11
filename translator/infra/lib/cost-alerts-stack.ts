import {
  Arn,
  CfnOutput,
  Stack,
  Tags,
  type StackProps,
  aws_budgets as budgets,
  aws_ce as ce,
  aws_iam as iam,
  aws_sns as sns,
  aws_sns_subscriptions as snsSubscriptions,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';

// The existing account-wide Cost Anomaly Detection monitor. This stack adds a
// separate subscription to it; it never modifies the monitor or the existing
// Default-Services-Subscription ($100 / 40%).
const DEFAULT_ANOMALY_MONITOR_ID = 'c491482e-e959-4488-b924-26c2d98f335f';

export interface CostAlertsStackProps extends StackProps {
  /** Email address for budget/anomaly notifications. Unset = no email delivery. */
  readonly budgetEmail?: string;
}

/**
 * Standalone AI cost visibility stack (Issue #43).
 *
 * Deliberately separate from ReInventTranslator and ReInventPicker so that
 * web/app deployments cannot disturb cost alerting and cost alerting cannot
 * trigger a web stack update.
 *
 * Scope: AWS Budgets service filters and the service-dimensional anomaly
 * monitor are ACCOUNT-WIDE. They cover Bedrock/Transcribe/Translate/Polly/
 * Rekognition usage from both apps (and anything else in the account); they
 * cannot be split per app. Billing data can lag up to 24 hours.
 */
export class CostAlertsStack extends Stack {
  constructor(scope: Construct, id: string, props: CostAlertsStackProps = {}) {
    super(scope, id, props);

    Tags.of(this).add('app', 'reinvent-cost-alerts');

    // ---------- Notification topic ----------
    const alerts = new sns.Topic(this, 'AiCostAlerts', {
      topicName: 'AiCostAlerts',
      displayName: 'AI cost alerts (re:Invent apps)',
    });
    alerts.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowBudgetsToPublishFromThisAccount',
        principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [alerts.topicArn],
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
        },
      }),
    );
    if (props.budgetEmail) {
      alerts.addSubscription(new snsSubscriptions.EmailSubscription(props.budgetEmail));
    }

    // ---------- Daily account-wide AI budget (USD 10) ----------
    const notifyTopic = (threshold: number): budgets.CfnBudget.NotificationWithSubscribersProperty => ({
      notification: {
        notificationType: 'ACTUAL',
        comparisonOperator: 'GREATER_THAN',
        threshold,
        thresholdType: 'PERCENTAGE',
      },
      // Exactly one delivery path: budget -> SNS topic -> email subscription.
      // Direct email subscribers are intentionally not used here.
      subscribers: [{ subscriptionType: 'SNS', address: alerts.topicArn }],
    });

    const dailyBudget = new budgets.CfnBudget(this, 'DailyAiBudget', {
      budget: {
        budgetName: 'ReInventApps-daily-ai',
        budgetType: 'COST',
        timeUnit: 'DAILY',
        budgetLimit: { amount: 10, unit: 'USD' },
        costFilters: {
          Service: [
            'Amazon Bedrock',
            'Amazon Transcribe',
            'Amazon Translate',
            'Amazon Polly',
            'Amazon Rekognition',
          ],
        },
      },
      notificationsWithSubscribers: [notifyTopic(80), notifyTopic(100)],
    });

    // ---------- Low-threshold anomaly subscription ----------
    // CE is a global service (empty region in the ARN), same as the monitor.
    const monitorArn = Arn.format(
      {
        service: 'ce',
        region: '',
        account: this.account,
        resource: 'anomalymonitor',
        resourceName: DEFAULT_ANOMALY_MONITOR_ID,
      },
      this,
    );

    let anomalySubscription: ce.CfnAnomalySubscription | undefined;
    if (props.budgetEmail) {
      anomalySubscription = new ce.CfnAnomalySubscription(this, 'LowImpactAnomalySubscription', {
        subscriptionName: 'ReInventApps-daily-ai-anomaly',
        monitorArnList: [monitorArn],
        frequency: 'DAILY',
        subscribers: [{ address: props.budgetEmail, type: 'EMAIL' }],
        thresholdExpression: JSON.stringify({
          And: [
            {
              Dimensions: {
                Key: 'ANOMALY_TOTAL_IMPACT_ABSOLUTE',
                Values: ['1.0'],
                MatchOptions: ['GREATER_THAN_OR_EQUAL'],
              },
            },
            {
              Dimensions: {
                Key: 'ANOMALY_TOTAL_IMPACT_PERCENTAGE',
                Values: ['30.0'],
                MatchOptions: ['GREATER_THAN_OR_EQUAL'],
              },
            },
          ],
        }),
      });
    }

    new CfnOutput(this, 'CostAlertsTopicArn', { value: alerts.topicArn });
    new CfnOutput(this, 'DailyAiBudgetName', { value: dailyBudget.ref });
    if (anomalySubscription) {
      new CfnOutput(this, 'AnomalySubscriptionArn', { value: anomalySubscription.attrSubscriptionArn });
    }
  }
}