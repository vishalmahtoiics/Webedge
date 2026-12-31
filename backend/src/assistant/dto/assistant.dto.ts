import { AssistantConversationKind, AssistantCredentialKind, AssistantSpeechEngine } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, IsUUID,
  Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested,
} from 'class-validator';

const nullable = () => ValidateIf((_o, value) => value !== null && value !== undefined);
/** Goes into a request body, a URL query and a log line. */
const MODEL = /^[\w.:/@-]{1,120}$/;

export class CapabilityChangeDto {
  @IsString() @MaxLength(60) key!: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() confirm?: boolean;
}

export class UpdateSettingsDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsIn(['ANTHROPIC', 'OPENAI_COMPATIBLE']) llmProvider?: AssistantCredentialKind;
  @IsOptional() @Matches(MODEL, { message: 'That is not a valid model name.' }) model?: string;
  @nullable() @IsIn(['low', 'medium', 'high', 'xhigh', 'max']) effort?: string | null;
  @IsOptional() @IsInt() @Min(1024) @Max(64_000) maxOutputTokens?: number;
  @nullable() @IsInt() @Min(1) @Max(100_000) dailyTurnLimit?: number | null;
  @IsOptional() @IsInt() @Min(2) @Max(200) historyMessages?: number;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(40) assistantName?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(12) @IsString({ each: true }) @MinLength(2, { each: true }) @MaxLength(40, { each: true })
  nameAliases?: string[];
  @IsOptional() @IsString() @MaxLength(8000) systemPrompt?: string;
  @IsOptional() @IsUUID() defaultPersonaId?: string;
  @IsOptional() @IsIn(Object.values(AssistantSpeechEngine)) sttEngine?: AssistantSpeechEngine;
  @IsOptional() @IsIn(Object.values(AssistantSpeechEngine)) ttsEngine?: AssistantSpeechEngine;
  @IsOptional() @Matches(MODEL, { message: 'That is not a valid model name.' }) sttModel?: string;
  @IsOptional() @Matches(MODEL, { message: 'That is not a valid model name.' }) ttsModel?: string;
  @nullable() @Matches(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/, { message: 'Use a language tag such as en-IN or hi-IN.' })
  language?: string | null;
  @IsOptional() @IsBoolean() nearbyEnabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => CapabilityChangeDto)
  capabilities?: CapabilityChangeDto[];
}

export class SetCredentialDto {
  @IsIn(Object.values(AssistantCredentialKind)) kind!: AssistantCredentialKind;
  @IsString() @MinLength(8, { message: 'That does not look like a valid API key.' }) @MaxLength(4096) token!: string;
  @IsOptional() @IsString() @MaxLength(500) baseUrl?: string;
}

export class PersonaDto {
  @IsString() @MinLength(2) @MaxLength(40) name!: string;
  @IsString() @MaxLength(200) description!: string;
  @IsString() @MinLength(10) @MaxLength(4000) prompt!: string;
  @IsIn(['FEMALE', 'MALE', 'NEUTRAL']) voiceGender!: string;
  @nullable() @Matches(/^\w{1,64}$/, { message: 'That is not a valid voice.' }) voiceId?: string | null;
  @IsNumber() @Min(0) @Max(1) stability!: number;
  @IsNumber() @Min(0) @Max(1) style!: number;
  @IsNumber() @Min(0.5) @Max(2) speed!: number;
  @IsNumber() @Min(0.5) @Max(2) pitch!: number;
  @IsBoolean() isActive!: boolean;
}

export class DeviceInfoDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(80) model?: string;
  @IsOptional() @IsIn(['tablet', 'phone']) formFactor?: string;
  @IsOptional() @IsString() @MaxLength(40) osVersion?: string;
  @IsOptional() @IsString() @MaxLength(40) appVersion?: string;
}

export class PairDto {
  @IsString() @MinLength(8) @MaxLength(16) code!: string;
  @ValidateNested() @Type(() => DeviceInfoDto) device!: DeviceInfoDto;
}

export class UpdateProfileDto {
  @IsOptional() @IsUUID() personaId?: string;
  @nullable() @IsString() @MaxLength(60) preferredName?: string | null;
}

export class ListConversationsDto {
  @IsOptional() @IsIn(Object.values(AssistantConversationKind)) kind?: AssistantConversationKind;
  @IsOptional() @IsString() @MaxLength(120) search?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) take?: number;
}

export class ReadConversationDto {
  @IsOptional() @IsISO8601() before?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) take?: number;
}

export class DeleteConversationsDto {
  @IsOptional() @IsIn(Object.values(AssistantConversationKind)) kind?: AssistantConversationKind;
}

export class RenameDto {
  @IsString() @MinLength(1) @MaxLength(120) title!: string;
}

export class UsageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) days?: number;
}
