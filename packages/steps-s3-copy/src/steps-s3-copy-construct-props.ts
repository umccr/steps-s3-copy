import { IVpc, SubnetType } from "aws-cdk-lib/aws-ec2";

export interface StepsS3CopyConstructProps {
  /**
   * The VPC that any associated compute will be executed in
   */
  readonly vpc: IVpc;

  /**
   * The VPC subnet that will be used for compute units (would generally
   * be "private with egress" - but should work with others if properly
   * configured).
   */
  readonly vpcSubnetSelection: SubnetType;

  /**
   * If present, sets the fixed name of the role that will perform all the S3 operations
   * in the target bucket account. This parameter exists because
   * destination organisations may want a specifically *named*
   * principal for target bucket resource policies.
   *
   * If undefined, CDK will choose the role name.
   */
  readonly writerRoleName?: string;

  /**
   * A bucket in the installation account that will be used for working
   * artifacts such as temporary files, distributed maps outputs etc.
   * These objects will be small, but the bucket can be set with a
   * lifecycle to delete the objects after 30 days (or however long the
   * maximum copy operation may be set to)
   */
  readonly workingBucket: string;

  /**
   * A slash terminated prefix in the workingBucket that will be used for all artifacts
   * created. Note that the prefix can be something simple such as a shared "temp/" folder, as
   * the copy out stack will itself handle making sure there is enough
   * uniqueness in artifacts so they don't clash.
   *
   * If undefined or the empty string, then artifacts will be created in the root
   * of the bucket.
   */
  readonly workingBucketPrefix?: string;

  /**
   * Whether the stack should use duration/timeouts that are more suited
   * to demonstration/development. i.e. seconds rather than minutes for the wait
   * for a writable destination bucket, days rather than weeks for the copy time-out.
   *
   * This does not affect thawing. The wait between thaw checks depends on the
   * retrieval tier (or on thawParams).
   */
  readonly aggressiveTimes?: boolean;

  /**
   * Whether the stack should be given any permissions to copy data into
   * the same account it is installed into. For demonstration/development
   * this might be useful - but in general this should be not set - as the
   * primary use case is to copy objects "out" of the account/buckets.
   */
  readonly allowWriteToInstalledAccount?: boolean;

  /**
   * The memory, in MiB, given to the Lambda that copies small objects.
   * Defaults to 128.
   */
  readonly smallCopyMemorySize?: number;
}
