import { Type } from 'class-transformer';
import {
  ArrayNotEmpty, ArrayUnique, IsArray, IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength, ValidateNested,
} from 'class-validator';
import { CHANNELS, type Channel } from './job';

export class RecipientDto {
  @IsOptional() @IsEmail() email?: string;
  /** E.164, e.g. +919876543210 */
  @IsOptional() @Matches(/^\+[1-9]\d{7,14}$/, { message: 'phone must be in E.164 format, like +919876543210' })
  phone?: string;
  @IsOptional() @IsString() @Length(1, 4096) deviceToken?: string;
}

export class SendNotificationDto {
  @ValidateNested() @Type(() => RecipientDto) to: RecipientDto;

  /** Defaults to every channel that has a recipient in `to`. */
  @IsOptional() @IsArray() @ArrayNotEmpty() @ArrayUnique() @IsIn(CHANNELS, { each: true })
  channels?: Channel[];

  @IsOptional() @IsString() @MaxLength(200) subject?: string;
  @IsString() @Length(1, 5000) message: string;
}

export const ADDRESS_FIELD: Record<Channel, keyof RecipientDto> = { email: 'email', sms: 'phone', push: 'deviceToken' };
